import { workspacePathsOverlap } from './workspace-mutation'

// 记下哪个会话从几时到几时在哪个文件夹里动过手。撤销一轮时靠它判断：
// 这段时间里变了的文件，会不会混着别的会话改的。

interface Span {
  owner: string
  root: string
  from: number
  to: number | null
  /** 用过写文件工具 */
  wrote: boolean
  /** 跑过命令或别的说不清会不会改文件的工具 */
  commands: boolean
}

export interface WorkspaceWork {
  noteWrite(): void
  noteCommand(): void
  /** 会话编号可能在跑的中途才定下来，结束时以最后的为准。返回是否该给这个会话存一份「这一轮结束时」 */
  end(owner?: string): boolean
}

export interface WorkSummary {
  /** 同一时间还有别人在这个文件夹里写过文件、跑过命令，或者太久以前、已经说不清 */
  shared: boolean
  wrote: boolean
  commands: boolean
}

const KEEP_ENDED_MS = 24 * 60 * 60 * 1000
const MAX_SPANS = 2_000
const spans: Span[] = []
/** 比这更早的事这里没有记录 */
let knownSince = Date.now()

function forgetOld(now: number): void {
  for (let i = 0; i < spans.length;) {
    const { to } = spans[i]
    if (to !== null && (now - to > KEEP_ENDED_MS || spans.length > MAX_SPANS)) {
      knownSince = Math.max(knownSince, to)
      spans.splice(i, 1)
    } else i += 1
  }
}

export function beginWork(owner: string, root: string, commands = false): WorkspaceWork {
  const span: Span = { owner, root, from: Date.now(), to: null, wrote: false, commands }
  forgetOld(span.from)
  spans.push(span)
  return {
    noteWrite: () => { span.wrote = true },
    noteCommand: () => { span.commands = true },
    end: (finalOwner) => {
      if (span.to !== null) return false
      if (finalOwner) span.owner = finalOwner
      span.to = Date.now()
      const mine = spans.filter((other) => other.owner === span.owner && workspacePathsOverlap(other.root, root))
      return mine.every((other) => other.to !== null) && (span.wrote || span.commands)
    }
  }
}

export function workSince(root: string, owner: string, from: number): WorkSummary {
  const summary: WorkSummary = { shared: from < knownSince, wrote: false, commands: false }
  for (const span of spans) {
    if ((span.to !== null && span.to < from) || !workspacePathsOverlap(span.root, root)) continue
    if (span.owner !== owner) summary.shared ||= span.wrote || span.commands
    else {
      summary.wrote ||= span.wrote
      summary.commands ||= span.commands
    }
  }
  return summary
}
