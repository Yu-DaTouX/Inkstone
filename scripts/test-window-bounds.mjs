import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'yan-window-bounds-'))
try {
  const outfile = join(dir, 'window-bounds.mjs')
  await build({ entryPoints: ['src/main/window-bounds.ts'], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent', external: ['electron'] })
  const { placeWindow, parseWindowState } = await import(pathToFileURL(outfile).href)

  const laptop = { x: 0, y: 0, width: 1366, height: 728 }
  const scaled = { x: 0, y: 0, width: 1280, height: 672 }
  const big = { x: 0, y: 0, width: 3840, height: 2100 }
  const right = { x: 1366, y: 0, width: 1920, height: 1040 }

  const first = placeWindow(null, [laptop], laptop)
  assert.deepEqual(first.bounds, { x: 69, y: 37, width: 1229, height: 655 }, '首次按可用区 90% 居中')
  assert.equal(first.maximized, false)
  const small = placeWindow(null, [scaled], scaled).bounds
  assert.ok(small.y + small.height <= scaled.height && small.height >= 600, '150% 缩放的 1080p 上也不越过任务栏')
  const capped = placeWindow(null, [big], big).bounds
  assert.ok(capped.width <= 1600 && capped.height <= 1000, '大屏首次不铺到巨大')

  const saved = { x: 1500, y: 100, width: 1200, height: 800, maximized: false }
  assert.deepEqual(placeWindow(saved, [laptop, right], laptop).bounds, { x: 1500, y: 100, width: 1200, height: 800 }, '还在屏幕上的位置原样恢复')
  assert.equal(placeWindow({ ...saved, maximized: true }, [laptop, right], laptop).maximized, true, '记住最大化')

  const gone = placeWindow(saved, [laptop], laptop).bounds
  assert.ok(gone.x >= 0 && gone.x + gone.width <= laptop.width && gone.y + gone.height <= laptop.height, '外接屏拔掉后拉回主屏', JSON.stringify(gone))
  assert.equal(gone.width, 1200, '拉回时保留宽度')
  assert.ok(gone.height <= laptop.height, '高度不超过可用区')

  const hanging = placeWindow({ x: 900, y: 500, width: 1000, height: 700, maximized: false }, [laptop], laptop).bounds
  assert.ok(hanging.x + hanging.width <= laptop.width && hanging.y + hanging.height <= laptop.height && hanging.y >= 0, '一半露在屏幕外时整体推回', JSON.stringify(hanging))

  const tooBig = placeWindow({ x: 0, y: 0, width: 2400, height: 1400, maximized: false }, [laptop], laptop).bounds
  assert.ok(tooBig.width <= laptop.width && tooBig.height <= laptop.height, '比屏幕还大时缩到可用区内')

  assert.equal(parseWindowState({ x: 1, y: 2, width: 0, height: 5 }), null, '尺寸为 0 的记录不用')
  assert.equal(parseWindowState({ x: 'a', y: 2, width: 3, height: 5 }), null, '坏数据不用')
  assert.deepEqual(parseWindowState({ x: -10.4, y: 2, width: 800.6, height: 600, maximized: 1 }), { x: -10, y: 2, width: 801, height: 600, maximized: false })

  console.log('test-window-bounds: 全部通过')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
