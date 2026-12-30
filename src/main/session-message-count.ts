import { open, type FileHandle } from 'node:fs/promises'

const MESSAGE_TEXT = '"type":"message"'
const MESSAGE_MARK = Buffer.from(MESSAGE_TEXT)
const COUNT_MAX_BYTES = 8 * 1024 * 1024
const COUNT_CHUNK = 1024 * 1024
const COUNT_ANCHOR = 64
const HEAD_ANCHOR = 256

interface MessageTally {
  lineEnd: number
  lines: number
  anchor: Buffer
  head: Buffer
}

const messageTallies = new Map<string, MessageTally>()

async function readRange(fh: FileHandle, start: number, end: number): Promise<Buffer> {
  const buf = Buffer.alloc(end - start)
  let done = 0
  while (done < buf.length) {
    const { bytesRead } = await fh.read(buf, done, buf.length - done, start + done)
    if (bytesRead <= 0) break
    done += bytesRead
  }
  return done === buf.length ? buf : buf.subarray(0, done)
}

async function tallyStillValid(fh: FileHandle, tally: MessageTally, size: number): Promise<boolean> {
  if (tally.lineEnd > size) return false
  if (!(await readRange(fh, 0, tally.head.length)).equals(tally.head)) return false
  return (await readRange(fh, tally.lineEnd - tally.anchor.length, tally.lineEnd)).equals(tally.anchor)
}

const counting = new Map<string, Promise<number>>()

// 同一文件的计数排队执行：后一次接着前一次记下的位置往后数，不再从头重复读取
export function countSessionMessages(path: string, completeLines?: readonly string[]): Promise<number> {
  const prior = counting.get(path)
  const run = (prior ? prior.then(() => undefined, () => undefined) : Promise.resolve()).then(() => {
    if (!completeLines) return countNow(path)
    messageTallies.delete(path)
    // 和流式计数一致：按行认标记，包含未写完的末行，不要求 JSON 有效。
    let count = 0
    for (const line of completeLines) if (line.includes(MESSAGE_TEXT)) count++
    return count
  })
  counting.set(path, run)
  return run.finally(() => {
    if (counting.get(path) === run) counting.delete(path)
  })
}

async function countNow(path: string): Promise<number> {
  const fh = await open(path, 'r')
  try {
    const { size } = await fh.stat()
    if (size > COUNT_MAX_BYTES) {
      messageTallies.delete(path)
      return -1
    }
    let tally = messageTallies.get(path)
    if (tally && !(await tallyStillValid(fh, tally, size))) tally = undefined
    let lineEnd = tally?.lineEnd ?? 0
    let lines = tally?.lines ?? 0
    // Only a partial marker can cross a chunk boundary. A marked line needs
    // no more content until its newline, even for a multi-megabyte image.
    const buffer = Buffer.allocUnsafe(Math.min(COUNT_CHUNK, size - lineEnd) + MESSAGE_MARK.length)
    let kept = 0, marked = false
    for (let at = lineEnd; at < size;) {
      const { bytesRead } = await fh.read(buffer, kept, Math.min(COUNT_CHUNK, size - at), at)
      if (!bytesRead) return -1
      const buf = buffer.subarray(0, kept + bytesRead)
      at += bytesRead
      let from = 0
      for (;;) {
        if (!marked) {
          const hit = buf.indexOf(MESSAGE_MARK, from)
          if (hit < 0) break
          marked = true
          from = hit + MESSAGE_MARK.length
        }
        const newline = buf.indexOf(10, from)
        if (newline < 0) break
        lines++
        marked = false
        from = newline + 1
      }
      const last = buf.lastIndexOf(10)
      if (last >= 0) lineEnd = at - buf.length + last + 1
      kept = marked ? 0 : Math.min(MESSAGE_MARK.length - 1, buf.length - last - 1)
      if (kept) buf.copy(buffer, 0, buf.length - kept)
    }
    const anchorStart = Math.max(0, lineEnd - COUNT_ANCHOR)
    messageTallies.set(path, {
      lineEnd,
      lines,
      anchor: await readRange(fh, anchorStart, lineEnd),
      head: await readRange(fh, 0, Math.min(lineEnd, HEAD_ANCHOR))
    })
    return lines + Number(marked)
  } catch {
    messageTallies.delete(path)
    return -1
  } finally {
    await fh.close()
  }
}

export function forgetSessionMessageCounts(present: ReadonlySet<string>): void {
  for (const path of messageTallies.keys()) if (!present.has(path)) messageTallies.delete(path)
}
