import { open, readdir, stat } from 'node:fs/promises'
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
    return info ? { ...file, mtime: info.mtimeMs } : null
  }))
  const taken = new Map()
  return files.filter(Boolean).sort((a, b) => b.mtime - a.mtime).filter((file) => {
    const family = projectFamily(file.dir)
    const count = (taken.get(family) ?? 0) + 1
    taken.set(family, count)
    return count <= perProject
  }).slice(0, total)
}

async function collect(root, dirs, skip, unsafe, limits) {
  const seen = new Map()
  for (const file of await newestFiles(root, dirs, skip, limits)) {
    const lines = await tailLines(file.path).catch(() => [])
    for (const { phrase, at } of phrasesIn(lines, unsafe)) {
      const key = phrase.toLowerCase()
      const item = seen.get(key) ?? { phrase, count: 0, at: 0, families: new Set() }
      item.count += 1
      if (at >= item.at) Object.assign(item, { phrase, at })
      item.families.add(projectFamily(file.dir))
      seen.set(key, item)
    }
  }
  return [...seen.values()]
}

const byUse = (a, b) => b.count - a.count || b.at - a.at

/** 本项目里常用的短句；不够时才补别处的，而且只补在两个以上项目里都说过的，免得带出别的项目的内容 */
export async function loadUserPhrases(sessionFile, unsafe) {
  if (!sessionFile) return []
  const dir = dirname(sessionFile)
  const root = dirname(dir)
  const family = projectFamily(basename(dir))
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  const own = await collect(root, dirs.filter((name) => projectFamily(name) === family), sessionFile, unsafe, { total: OWN_FILES, perProject: OWN_FILES })
  const repeated = own.filter((item) => item.count > 1).sort(byUse)
  const singles = own.filter((item) => item.count === 1).sort((a, b) => b.at - a.at).slice(0, MAX_SINGLES)
  const picked = [...repeated.slice(0, MAX_PHRASES - singles.length), ...singles]
  if (picked.length < ENOUGH) {
    const known = new Set(picked.map((item) => item.phrase.toLowerCase()))
    const others = await collect(root, dirs.filter((name) => projectFamily(name) !== family), sessionFile, unsafe, { total: OTHER_FILES, perProject: OTHER_FILES_PER_PROJECT })
    picked.push(...others.filter((item) => item.families.size > 1 && !known.has(item.phrase.toLowerCase())).sort(byUse).slice(0, MAX_PHRASES - picked.length))
  }
  return picked.map(({ phrase, count }) => ({ phrase, count }))
}
