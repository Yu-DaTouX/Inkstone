import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { hostMessageKind } from './host-message.js'

const OWN_FILES = 30
const OTHER_FILES = 60
const OTHER_FILES_PER_PROJECT = 5
const TAIL_BYTES = 2 * 1024 * 1024
const MAX_CHARS = 24
const MAX_PHRASES = 12
const MAX_SINGLES = 4
const ENOUGH = 5

/** 会话目录名里工作树带 `-worktrees-…` 后缀，和原项目算同一个 */
export function projectFamily(dirName) {
  return dirName.replace(/-worktrees-.*$/, '').replace(/--$/, '')
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content) || content.some((block) => block?.type !== 'text')) return ''
  return content.map((block) => String(block.text ?? '')).join('\n')
}

/** @param {any} text @param {(line: string) => boolean} [unsafe] */
export function habitPhrase(text, unsafe = () => false) {
  const line = String(text ?? '').trim()
  if (!line || line.length > MAX_CHARS || /[\r\n<>@]|:\/\/|[A-Za-z]:[\\/]|\[Image/.test(line) || /^[!/]/.test(line)) return ''
  if (!/[\p{L}\p{N}]/u.test(line) || hostMessageKind(line) !== null || unsafe(line)) return ''
  return line.replace(/\s+/g, ' ').replace(/[。.!！~～]+$/, '')
}

/** 只收助手答完一轮之后用户发的话；开场和插话不是「下一句」 */
export function phrasesIn(lines, unsafe) {
  const found = []
  let afterReply = false
  for (const line of lines) {
    // 工具结果和带图消息可能有几 MB，先看开头再决定要不要解析
    const role = /"role":"(user|assistant|toolResult)"/.exec(line.slice(0, 400))?.[1]
    if (!role) continue
    if (role === 'toolResult') {
      afterReply = false
      continue
    }
    if (role === 'user' && (!afterReply || line.length > 4000)) {
      afterReply = false
      continue
    }
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (role === 'assistant') {
      afterReply = entry.message?.stopReason === 'stop'
      continue
    }
    afterReply = false
    const phrase = habitPhrase(textOf(entry.message?.content), unsafe)
    if (phrase) found.push({ phrase, at: Date.parse(entry.timestamp) || 0 })
  }
  return found
}

async function tailLines(path) {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    const start = Math.max(0, size - TAIL_BYTES)
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n')
    return start > 0 ? lines.slice(1) : lines
  } finally {
    await handle.close()
  }
}

async function newestFiles(root, dirs, skip, { total, perProject }) {
  const listed = await Promise.all(dirs.map(async (dir) => {
    const names = await readdir(join(root, dir)).catch(() => [])
    return names.filter((name) => name.endsWith('.jsonl')).map((name) => ({ dir, path: join(root, dir, name) }))
  }))
  const files = await Promise.all(listed.flat().filter((file) => resolve(file.path) !== resolve(skip)).map(async (file) => {
    const info = await stat(file.path).catch(() => null)
    return info?.isFile() ? { ...file, mtime: info.mtimeMs, stamp: `${info.size}:${info.mtimeMs}:${info.ctimeMs}` } : null
  }))
  const taken = new Map()
  return files.filter(Boolean).sort((a, b) => b.mtime - a.mtime).filter((file) => {
    const family = projectFamily(file.dir)
    const count = (taken.get(family) ?? 0) + 1
    taken.set(family, count)
    return count <= perProject
  }).slice(0, total)
}

const digest = (text) => createHash('sha256').update(text).digest('hex')

function summarize(lines, unsafe) {
  const entries = new Map()
  for (const { phrase, at } of phrasesIn(lines, unsafe)) {
    const key = phrase.toLowerCase()
    const entry = entries.get(key) ?? { phrase, at, count: 0 }
    entry.count++
    if (at >= entry.at) Object.assign(entry, { phrase, at })
    entries.set(key, entry)
  }
  return [...entries.values()]
}

// 按会话文件失效，重写或删除历史时不保留旧计数。缓存不含原始消息、路径或助手回复。
async function phraseIndex(root, unsafe, cacheDir, metrics) {
  const path = cacheDir && join(cacheDir, `habits-v1-${digest(resolve(root))}.json`)
  const previous = path ? await readFile(path, 'utf8').then(JSON.parse).catch(() => null) : null
  const next = Object.create(null)
  let dirty = false
  return {
    async get(file) {
      const key = digest(file.path)
      const cached = previous?.[key]
      if (cached?.stamp === file.stamp && Array.isArray(cached.items) && cached.items.every(item =>
        typeof item?.phrase === 'string' && item.phrase && habitPhrase(item.phrase, unsafe) === item.phrase &&
        Number.isFinite(item.at) && Number.isSafeInteger(item.count) && item.count > 0)) {
        next[key] = cached
        if (metrics) metrics.hits++
        return cached.items
      }
      const lines = await tailLines(file.path).catch(() => null)
      if (!lines) return []
      if (metrics) metrics.reads++
      const items = summarize(lines, unsafe)
      next[key] = { stamp: file.stamp, items }
      dirty = true
      return items
    },
    async save() {
      if (!path || (!dirty && Object.keys(previous ?? {}).length === Object.keys(next).length)) return
      const temp = `${path}.${randomUUID()}.tmp`
      try {
        await mkdir(cacheDir, { recursive: true, mode: 0o700 })
        await writeFile(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
        await rename(temp, path)
      } catch {
        await unlink(temp).catch(() => {})
      }
    }
  }
}

async function collect(root, dirs, skip, index, limits) {
  const seen = new Map()
  for (const file of await newestFiles(root, dirs, skip, limits)) {
    for (const { phrase, at, count } of await index.get(file)) {
      const key = phrase.toLowerCase()
      const item = seen.get(key) ?? { phrase, count: 0, at: 0, families: new Set() }
      item.count += count
      if (at >= item.at) Object.assign(item, { phrase, at })
      item.families.add(projectFamily(file.dir))
      seen.set(key, item)
    }
  }
  return [...seen.values()]
}

const byUse = (a, b) => b.count - a.count || b.at - a.at

/** 本项目里常用的短句；不够时才补别处的，而且只补在两个以上项目里都说过的，免得带出别的项目的内容
 * @param {string} sessionFile
 * @param {(line: string) => boolean} [unsafe]
 * @param {{ cacheDir?: string, metrics?: Record<string, number> }} [options]
 */
export async function loadUserPhrases(sessionFile, unsafe, { cacheDir, metrics } = {}) {
  if (!sessionFile) return []
  const dir = dirname(sessionFile)
  const root = dirname(dir)
  const family = projectFamily(basename(dir))
  if (metrics) Object.assign(metrics, { hits: 0, reads: 0 })
  const index = await phraseIndex(root, unsafe, cacheDir, metrics)
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  const own = await collect(root, dirs.filter((name) => projectFamily(name) === family), sessionFile, index, { total: OWN_FILES, perProject: OWN_FILES })
  const repeated = own.filter((item) => item.count > 1).sort(byUse)
  const singles = own.filter((item) => item.count === 1).sort((a, b) => b.at - a.at).slice(0, MAX_SINGLES)
  const picked = [...repeated.slice(0, MAX_PHRASES - singles.length), ...singles]
  if (picked.length < ENOUGH) {
    const known = new Set(picked.map((item) => item.phrase.toLowerCase()))
    const others = await collect(root, dirs.filter((name) => projectFamily(name) !== family), sessionFile, index, { total: OTHER_FILES, perProject: OTHER_FILES_PER_PROJECT })
    picked.push(...others.filter((item) => item.families.size > 1 && !known.has(item.phrase.toLowerCase())).sort(byUse).slice(0, MAX_PHRASES - picked.length))
  }
  await index.save()
  return picked.map(({ phrase, count }) => ({ phrase, count }))
}
