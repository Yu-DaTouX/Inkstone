import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, readdir, stat, unlink, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { atomicWriteFile } from './atomic-write'

// Magpie reads a flat PI_CODING_AGENT_SESSION_DIR in addition to Pi's own
// sessions. Only project metering fields, never link the original transcripts.
async function* project(path: string, id: string): AsyncGenerator<string> {
  let since = -Infinity
  let provider = ''
  let model = ''
  const input = createReadStream(path, { encoding: 'utf8' })
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (!line.includes('"usage"') && !line.includes('"session"') && !line.includes('"model_change"')) continue
      let row
      try { row = JSON.parse(line) } catch { continue }
      if (typeof row?.timestamp !== 'string') continue
      const time = Date.parse(row.timestamp)
      if (!Number.isFinite(time)) continue
      const timestamp = new Date(time).toISOString()
      if (row.type === 'session') {
        if (row.parentSession) since = time
        yield JSON.stringify({ type: 'session', version: 3, id, timestamp }) + '\n'
        continue
      }
      const assistant = row.type === 'message' && row.message?.role === 'assistant'
      if (assistant || row.type === 'model_change') {
        const source = assistant ? row.message : row
        if (typeof source.provider === 'string') provider = source.provider
        const name = assistant ? source.model : source.modelId
        if (typeof name === 'string') model = name
      }
      if (time < since || (!assistant && !['usage', 'model_usage', 'compaction', 'branch_summary'].includes(row.type))) continue
      const source = assistant ? row.message : row
      const raw = source.usage
      if (!raw) continue
      const usage: Record<string, number> = {}
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']) {
        if (Number.isSafeInteger(raw[key]) && raw[key] > 0) usage[key] = raw[key]
      }
      if (!Object.keys(usage).length) continue
      yield JSON.stringify({
        type: 'usage', timestamp, usage,
        provider: typeof source.provider === 'string' ? source.provider : provider,
        model: typeof source.model === 'string' ? source.model : model
      }) + '\n'
    }
  } finally {
    input.destroy()
  }
}

async function entries(dir: string) {
  try { return await readdir(dir, { withFileTypes: true }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export async function syncMagpieUsage(roots: string[], out: string): Promise<void> {
  await mkdir(out, { recursive: true })
  if ((await lstat(out)).isSymbolicLink()) throw new Error('Unexpected Magpie cache link')
  // Windows rounds timestamps when setting file times. Keep the original
  // precision and size so unchanged multi-GB archives stay off the read path.
  const index = join(out, 'index.json')
  const previous = await readFile(index, 'utf8').then(text => JSON.parse(text)).catch(() => null)
  const next: Record<string, string> = {}
  const stale = new Set((await entries(out)).filter(e => e.isFile() && /^inkstone_[a-f0-9]{32}\.jsonl$/.test(e.name)).map(e => e.name))
  async function scan(dir: string, depth: number): Promise<void> {
    for (const e of await entries(dir)) {
      const path = join(dir, e.name)
      if (e.isDirectory() && depth) await scan(path, depth - 1)
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue
      // Pi preserves the filename across moves and copies of a session.
      const id = createHash('sha256').update(e.name).digest('hex').slice(0, 32)
      if (next[id]) continue
      const name = 'inkstone_' + id + '.jsonl'
      const target = join(out, name)
      const source = await stat(path)
      next[id] = source.size + '/' + source.mtimeMs
      if (stale.delete(name) && previous?.[id] === next[id]) continue
      await atomicWriteFile(target, project(path, id), { mode: 0o600, strictReplace: true })
      await utimes(target, source.mtime, source.mtime)
    }
  }
  for (const root of roots) await scan(root, 1)
  for (const name of stale) await unlink(join(out, name))
  const encoded = JSON.stringify(next)
  if (encoded !== JSON.stringify(previous)) await atomicWriteFile(index, encoded, { mode: 0o600, strictReplace: true })
}
