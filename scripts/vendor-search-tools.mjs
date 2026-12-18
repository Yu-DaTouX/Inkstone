#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, copyFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
export const SEARCH_TOOLS_DIR = join(ROOT, 'resources', 'search-tools')

export const SEARCH_TOOL_PINS = {
  'win32-x64': [
    {
      binary: 'rg.exe',
      version: '15.2.0',
      url: 'https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-x86_64-pc-windows-msvc.zip',
      size: 1789611,
      sha256: '71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5'
    },
    {
      binary: 'fd.exe',
      version: '10.5.0',
      url: 'https://github.com/sharkdp/fd/releases/download/v10.5.0/fd-v10.5.0-x86_64-pc-windows-msvc.zip',
      size: 1535063,
      sha256: 'a227701b8551c35a9931d9f6da75503cf86d88e182d71fb849a70864c5d57cd7'
    }
  ],
  'linux-x64': [
    {
      binary: 'rg',
      version: '15.2.0',
      url: 'https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-x86_64-unknown-linux-musl.tar.gz',
      size: 2265718,
      sha256: '33e15bcf1624b25cdd2a55813a47a2f95dbe126268203e76aa6a585d1e7b149c'
    },
    {
      binary: 'fd',
      version: '10.5.0',
      url: 'https://github.com/sharkdp/fd/releases/download/v10.5.0/fd-v10.5.0-x86_64-unknown-linux-musl.tar.gz',
      size: 1573549,
      sha256: '761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7'
    }
  ]
}

const MANIFEST = 'search-tools.json'

function systemTar() {
  if (process.platform !== 'win32') return 'tar'
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
}

function findFile(dir, name) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      const found = findFile(path, name)
      if (found) return found
    } else if (entry.toLowerCase() === name.toLowerCase()) return path
  }
  return null
}

function readManifest(dir) {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8'))
    return manifest && typeof manifest === 'object' ? manifest : {}
  } catch {
    return {}
  }
}

export function vendoredUpToDate(pins, dir = SEARCH_TOOLS_DIR) {
  const manifest = readManifest(dir)
  return pins.every((pin) => manifest[pin.binary] === pin.sha256 && existsSync(join(dir, pin.binary)))
}

async function fetchPinned(pin, file) {
  const response = await fetch(pin.url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`${pin.url}: HTTP ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  const sha256 = createHash('sha256').update(data).digest('hex')
  if (data.length !== pin.size || sha256 !== pin.sha256) throw new Error(`${pin.url}: size/sha256 mismatch (${data.length}, ${sha256})`)
  writeFileSync(file, data)
}

async function main() {
  const key = `${process.platform}-${process.arch}`
  const pins = SEARCH_TOOL_PINS[key]
  if (!pins) {
    console.log(`search tools: no pinned binaries for ${key}, skipped`)
    return
  }
  if (vendoredUpToDate(pins)) {
    console.log(`search tools: up to date in ${SEARCH_TOOLS_DIR}`)
    return
  }
  if (process.argv.includes('--check')) {
    console.error('search tools: missing or outdated; run npm run vendor:search-tools')
    process.exit(1)
  }
  const work = mkdtempSync(join(tmpdir(), 'inkstone-search-tools-'))
  try {
    mkdirSync(SEARCH_TOOLS_DIR, { recursive: true })
    // Windows and Linux binaries share this directory, so keep the other platform's entries.
    const manifest = readManifest(SEARCH_TOOLS_DIR)
    for (const pin of pins) {
      const archive = join(work, `${pin.binary}.archive`)
      await fetchPinned(pin, archive)
      const extracted = join(work, pin.binary.replace(/\W/g, '_'))
      mkdirSync(extracted)
      execFileSync(systemTar(), ['-xf', archive, '-C', extracted])
      const found = findFile(extracted, pin.binary)
      if (!found) throw new Error(`${pin.binary} not found in ${pin.url}`)
      copyFileSync(found, join(SEARCH_TOOLS_DIR, pin.binary))
      if (process.platform !== 'win32') chmodSync(join(SEARCH_TOOLS_DIR, pin.binary), 0o755)
      manifest[pin.binary] = pin.sha256
      console.log(`search tools: ${pin.binary} ${pin.version}`)
    }
    writeFileSync(join(SEARCH_TOOLS_DIR, MANIFEST), JSON.stringify(manifest, null, 2))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('vendor-search-tools.mjs')) {
  await main()
}
