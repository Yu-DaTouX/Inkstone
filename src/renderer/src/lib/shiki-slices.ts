import type { Root } from 'hast'

const SLICE_MS = 6

export interface GrowingDocument {
  /** 传入更长的前缀，只给新增部分分词；做不了增量时返回 false */
  feed(code: string): boolean
  root(): Root
  dispose(): void
}

/** 逐行喂给增量分词器，随时能停；结果和整段一次分词相同 */
export class SlicedDocument {
  private offset = 0

  constructor(private readonly document: GrowingDocument, private readonly code: string) {}

  /** 做到 deadline 为止，至少做一行；做完返回整份结果 */
  run(deadline: number, now: () => number = () => performance.now()): Root | null {
    do {
      const end = this.code.indexOf('\n', this.offset)
      this.offset = end < 0 ? this.code.length : end + 1
      if (!this.document.feed(this.code.slice(0, this.offset))) throw new Error('not incremental')
      if (end >= 0) continue
      const root = this.document.root()
      this.document.dispose()
      return root
    } while (now() < deadline)
    return null
  }

  dispose(): void {
    this.document.dispose()
  }
}

interface Job {
  sliced: SlicedDocument
  done: (root: Root | null) => void
}

const queue: Job[] = []
let channel: MessageChannel | null = null
let scheduled = false

function schedule(): void {
  if (scheduled) return
  if (!queue.length) {
    channel?.port1.close()
    channel = null
    return
  }
  scheduled = true
  if (!channel) {
    channel = new MessageChannel()
    channel.port1.onmessage = drain
  }
  channel.port2.postMessage(0)
}

function drain(): void {
  scheduled = false
  const job = queue[0]
  if (!job) return
  let root: Root | null = null
  let failed = false
  try {
    root = job.sliced.run(performance.now() + SLICE_MS)
  } catch {
    failed = true
  }
  if (root || failed) {
    queue.shift()
    job.done(root)
  }
  schedule()
}

/** 后台分片做完再回调，做不了时回调 null；返回取消函数 */
export function finishInSlices(sliced: SlicedDocument, done: (root: Root | null) => void): () => void {
  const job: Job = { sliced, done }
  queue.push(job)
  schedule()
  return () => {
    const at = queue.indexOf(job)
    if (at < 0) return
    queue.splice(at, 1)
    sliced.dispose()
  }
}
