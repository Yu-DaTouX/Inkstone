#!/usr/bin/env npx electron
import './lib/stdio-guard.mjs'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DESIGN_PATH,
  GEOMETRY_OUT,
  MANIFEST_NAME,
  SVG_OUT,
  buildManifest,
  dedupedFrames,
  readDesign,
  renderGeometryModule,
  renderSvg,
  trayFilePath,
  validateDesign
} from './lib/brand.mjs'
import { syncBootBrand } from './design/sync-boot-brand.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const checkOnly = process.argv.includes('--check')

const trayOnly = process.argv.includes('--tray-only')

if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE) {
  const electron = process.versions.electron ? process.execPath : (await import('electron')).default
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  execFileSync(electron, process.argv.slice(1), { env, stdio: 'inherit' })
  process.exit(0)
}

const { design, hash } = readDesign(join(root, DESIGN_PATH))
validateDesign(design)
const colors = design.colors

const boot = trayOnly ? null : syncBootBrand({ root, design, checkOnly })

function cellsFor(gridKey, symbolLayer) {
  const mask = design.masks[gridKey]
  const cells = []
  mask.frame.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) if (row[x] !== '.') cells.push({ x, y, layer: 'frame' })
  })
  if (symbolLayer === 'question') {
    mask.question.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) if (row[x] !== '.') cells.push({ x, y, layer: 'symbol' })
    })
  }
  return cells
}

function gridForPx(px) {
  return String(px) === '24' ? 24 : 16
}

function trayJob(sizePx, theme, symbolLayer, alpha01) {
  const grid = gridForPx(sizePx)
  const symbol = theme === 'on-dark' ? colors.trayOnDark : colors.trayOnLight
  return {
    kind: 'tray',
    size: sizePx,
    grid,
    alpha: alpha01,
    cells: cellsFor(grid, symbolLayer),
    prompt: symbolLayer === 'prompt',
    color: symbol
  }
}

async function main() {
  const { app, BrowserWindow } = await import('electron')
  const userData = mkdtempSync(join(tmpdir(), 'inkstone-icon-'))
  app.setPath('userData', userData)
  await app.whenReady()
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  try {
    await win.loadURL('data:text/html,<html><body></body></html>')

    const icoSizes = design.outputs.icoSizes

    const jobs = []
    const targets = []
    const addJob = (job, target) => {
      jobs.push(job)
      targets.push(target)
    }

    for (const size of icoSizes) {
      addJob({ kind: 'tile', size }, { type: 'ico', size })
    }
    addJob({ kind: 'tile', size: design.outputs.iconPng }, { type: 'iconPng' })

    const traySizes = design.outputs.traySizes
    for (const theme of design.outputs.trayThemes) {
      for (const { px } of traySizes) {
        addJob(trayJob(px, theme, 'prompt', 1), { type: 'tray', rel: trayFilePath(design, theme, px, 'idle', 0, 'static-idle') })
        addJob(trayJob(px, theme, 'question', 1), { type: 'tray', rel: trayFilePath(design, theme, px, 'waiting', 0, 'static-waiting') })
      }
    }

    for (const state of ['running', 'waiting']) {
      const spec = design.animation.states[state]
      dedupedFrames(design, state).forEach((frame, index) => {
        const alpha01 = frame.alpha255 / 255
        for (const theme of design.outputs.trayThemes) {
          for (const { px } of traySizes) {
            addJob(trayJob(px, theme, spec.symbol, alpha01), { type: 'tray', rel: trayFilePath(design, theme, px, state, index) })
          }
        }
      })
    }

    const svgDataUrl =
      'data:image/svg+xml;base64,' +
      Buffer.from(renderSvg(design, { frame: colors.frame, accent: colors.accent }), 'utf8').toString('base64')

    const args = [jobs, svgDataUrl, colors, design.geometry, design.outputs]
    const rendered = await win.webContents.executeJavaScript(`${RENDER}(...${JSON.stringify(args)})`)
    const pngs = rendered.map((b64) => Buffer.from(b64, 'base64'))
    if (pngs.length !== jobs.length) throw new Error(`渲染帧数不符：期望 ${jobs.length}，实际 ${pngs.length}`)

    const ico = icoSizes.map((size) => ({ size, data: pngs[targets.findIndex((t) => t.type === 'ico' && t.size === size)] }))
    const outputs = [
      { rel: SVG_OUT, data: Buffer.from(renderSvg(design), 'utf8') },
      { rel: GEOMETRY_OUT, data: Buffer.from(renderGeometryModule(design, hash), 'utf8') },
      { rel: `build/tray/${MANIFEST_NAME}`, data: Buffer.from(`${JSON.stringify(buildManifest(design, hash), null, 2)}\n`, 'utf8') },
      { rel: 'build/icon.png', data: pngs[targets.findIndex((t) => t.type === 'iconPng')] },
      { rel: 'build/icon.ico', data: icoFromPngs(ico) }
    ]
    targets.forEach((target, i) => {
      if (target.type === 'tray') outputs.push({ rel: `build/tray/${target.rel}`, data: pngs[i] })
    })

    if (trayOnly) {
      writeOrCheck(outputs.filter(({ rel }) => rel.startsWith('build/tray/')))
      console.log('已生成托盘图标及动画帧。')
    } else {
      writeOrCheck(outputs)
      await report(outputs, boot)
    }
  } finally {
    win.destroy()
    try {
      rmSync(userData, { recursive: true, force: true })
    } catch {
    }
  }
  app.exit(0)
}

function writeOrCheck(outputs) {
  for (const { rel, data } of outputs) {
    const abs = join(root, rel)
    if (checkOnly) {
      let existing
      try {
        existing = readFileSync(abs)
      } catch {
        throw new Error(`check:brand 缺失产物 ${rel}（先运行 npm run icon）`)
      }
      if (!existing.equals(data)) throw new Error(`check:brand 产物与真源不一致：${rel}`)
    } else {
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, data)
    }
  }
}

async function report(outputs, boot) {
  if (checkOnly) {
    console.log(`check:brand 通过：${outputs.length} 个产物与真源一致（source ${hash.slice(0, 12)}），启动画面投影 ${boot.rel} 一致`)
  } else {
    const tray = outputs.filter((o) => o.rel.startsWith('build/tray/tray-')).length
    console.log(
      `写入品牌素材：${SVG_OUT}、build/icon.ico（${design.outputs.icoSizes.join('/')}）、build/icon.png（${design.outputs.iconPng}）、` +
        `build/tray/（${tray} 张，含去重动画帧）、${MANIFEST_NAME}、${GEOMETRY_OUT}（source ${hash.slice(0, 12)}）、` +
        `启动画面投影 ${boot.rel}${boot.changed ? '（已更新）' : '（无变化）'}`
    )
  }
}

function icoFromPngs(entries) {
  const count = entries.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)
  const dir = Buffer.alloc(16 * count)
  let offset = 6 + 16 * count
  entries.forEach(({ size, data }, i) => {
    const e = i * 16
    dir.writeUInt8(size >= 256 ? 0 : size, e + 0)
    dir.writeUInt8(size >= 256 ? 0 : size, e + 1)
    dir.writeUInt8(0, e + 2)
    dir.writeUInt8(0, e + 3)
    dir.writeUInt16LE(1, e + 4)
    dir.writeUInt16LE(32, e + 6)
    dir.writeUInt32LE(data.length, e + 8)
    dir.writeUInt32LE(offset, e + 12)
    offset += data.length
  })
  return Buffer.concat([header, dir, ...entries.map((e) => e.data)])
}

const RENDER = `(async (jobs, svgUrl, B, geometry, outputs) => {
  const img = new Image()
  img.src = svgUrl
  await img.decode()
  const tile = (ctx, size, radius) => {
    ctx.beginPath(); ctx.roundRect(0, 0, size, size, radius); ctx.fillStyle = B.tile; ctx.fill()
    const w = Math.max(1, size / 100)
    ctx.beginPath(); ctx.roundRect(w / 2, w / 2, size - w, size - w, radius - w / 2); ctx.strokeStyle = B.rim; ctx.lineWidth = w; ctx.stroke()
  }
  // 只让符号参与托盘呼吸动画，石框始终保持像素对齐。
  const prompt = geometry.prompt.map(part => ({ ...part, path: new Path2D(part.path) }))
  const cells = (ctx, job, d) => {
    const k = job.size / job.grid
    ctx.fillStyle = job.color
    for (const cell of job.cells) {
      ctx.globalAlpha = cell.layer === 'frame' ? 1 : job.alpha
      const x0 = Math.round(cell.x * k), y0 = Math.round(cell.y * k)
      ctx.fillRect(x0, y0, Math.round((cell.x + 1) * k) - x0, Math.round((cell.y + 1) * k) - y0)
    }
    if (job.prompt) {
      const [x, y, w, h] = geometry.viewBox
      ctx.translate((job.size - d) / 2, (job.size - d) / 2)
      ctx.scale(d / w, d / h)
      ctx.translate(-x, -y)
      ctx.globalAlpha = job.alpha
      ctx.strokeStyle = job.color
      for (const part of prompt) {
        ctx.lineWidth = part.strokeWidth
        ctx.lineCap = part.linecap
        ctx.lineJoin = part.linejoin
        ctx.stroke(part.path)
      }
    }
  }
  return jobs.map((job) => {
    const c = document.createElement('canvas'); c.width = c.height = job.size
    const ctx = c.getContext('2d')
    // 按实际尺寸栅格化，避免 32px 把 16px 的斜线逐格放大。
    const pad = outputs.smallIconPadding[job.size]
    const d = pad == null ? job.size : (job.size - 2 * pad) / outputs.frameWidthRatio
    if (job.kind === 'tile') {
      tile(ctx, job.size, job.size * 0.22)
      const o = (job.size - d) / 2
      ctx.drawImage(img, o, o, d, d)
    } else {
      cells(ctx, job, d)
    }
    return c.toDataURL('image/png').split(',')[1]
  })
})`

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
