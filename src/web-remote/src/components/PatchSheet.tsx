import { useEffect, useState, type ReactElement } from 'react'
import type { RemoteSessionDiff, RemoteSubagentPatch } from '@shared/remote-protocol'
import { ArrowLeft, ChevronDown, X } from '@icons'
import type { RemoteClient } from '../api/client'
import { splitPatch, type PatchFile } from '../api/patch'
import { Sheet } from './ActionSheet'

const STATUS: Record<string, string> = { A: '新增', '?': '新增', D: '删除', R: '改名', U: '冲突' }
const OMITTED: Record<string, string> = { binary: '二进制文件', large: '内容太长，请在电脑上看', sensitive: '可能含密钥，请在电脑上看' }
const SIGN = { add: '+', del: '−', ctx: '', hunk: '' } as const
/** 改动特别长的文件先收着，免得把后面的文件顶到看不见 */
const LONG_FILE = 600

export function DiffCounts({ added, removed }: { added: number; removed: number }): ReactElement {
  return (
    <span className="rw-counts">
      {added > 0 ? <span className="v3w-diff-add">+{added}</span> : null}
      {removed > 0 ? <span className="v3w-diff-del">−{removed}</span> : null}
    </span>
  )
}

function PatchFiles({ files }: { files: readonly PatchFile[] }): ReactElement {
  return (
    <>
      {files.map((file, index) => {
        const cut = file.path.lastIndexOf('/')
        return (
          <details key={file.path || index} open={file.lines.length <= LONG_FILE}>
            <summary>
              <span className="rw-patch-name">
                <strong>{file.path.slice(cut + 1)}{STATUS[file.status ?? ''] ? <small>{STATUS[file.status!]}</small> : null}</strong>
                {cut > 0 ? <small>{file.path.slice(0, cut)}</small> : null}
              </span>
              {file.omitted === 'binary' ? null : <DiffCounts added={file.added} removed={file.removed} />}
              <ChevronDown size={14} aria-hidden />
            </summary>
            {file.lines.length ? (
              <div className="rw-patch-code">
                {file.lines.map((line, i) => line.kind === 'hunk'
                  ? <div key={i} data-kind="hunk">{line.text || '⋯'}</div>
                  : <div key={i} data-kind={line.kind}><span aria-hidden>{line.no}</span><span>{SIGN[line.kind]}</span><code>{line.text || ' '}</code></div>)}
              </div>
            ) : <p>{file.omitted ? OMITTED[file.omitted] ?? '请在电脑上看' : '没有文字改动'}</p>}
          </details>
        )
      })}
    </>
  )
}

/** rev 变了就重读，读到之前留着旧内容 */
function usePatch<T>(load: () => Promise<T>, key: string, rev?: unknown): { data: T | null; error: string } {
  const [state, setState] = useState<{ data: T | null; error: string }>({ data: null, error: '' })
  useEffect(() => {
    let current = true
    load().then(
      (data) => { if (current) setState({ data, error: '' }) },
      (err) => { if (current) setState({ data: null, error: err instanceof Error ? err.message : String(err) }) }
    )
    return () => { current = false }
    // load 每次渲染都是新函数，只跟着看的对象走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, rev])
  return state
}

function PatchView({ title, sub, files, error, truncated, side, onClose }: { title: string; sub?: string; files: PatchFile[] | null; error: string; truncated?: boolean; side?: boolean; onClose: () => void }): ReactElement {
  const head = (
      <header className="rw-bar">
        <button type="button" className="rw-round" aria-label={side ? '关闭' : '返回'} onClick={onClose}>{side ? <X size={18} /> : <ArrowLeft size={20} />}</button>
        <h1>{title}{sub ? <small>{sub}</small> : null}</h1>
        {files && !truncated ? <DiffCounts added={files.reduce((n, f) => n + f.added, 0)} removed={files.reduce((n, f) => n + f.removed, 0)} /> : null}
        {side ? null : <button type="button" className="rw-bar-close" aria-label="关闭" onClick={onClose}><X size={18} /></button>}
      </header>
  )
  const body = (
      <div className="rw-picker-list rw-patch" data-testid="remote-patch">
        {error ? <div className="v3w-msg-error" role="alert">{error}</div> : null}
        {!files && !error ? <p>加载中…</p> : null}
        {files && !files.length ? <p>没有文字改动</p> : null}
        {files ? <PatchFiles files={files} /> : null}
        {truncated ? <p>改动太多，其余的在电脑上看</p> : null}
      </div>
  )
  return side
    ? <aside className="rw-beside" aria-label={title}>{head}{body}</aside>
    : <Sheet title={title} onClose={onClose} className="rw-patch-sheet" head={head}>{body}</Sheet>
}

/** 子 Agent 的改动内容，只看不改；合并和放弃仍在活动页 */
export function PatchSheet({ client, sessionId, runId, title, onClose }: { client: RemoteClient; sessionId: string; runId: string; title: string; onClose: () => void }): ReactElement {
  const { data, error } = usePatch<RemoteSubagentPatch>(() => client.subagentPatch(sessionId, runId), `${sessionId}/${runId}`)
  return <PatchView title={title} files={data ? splitPatch(data.patch) : null} error={error} truncated={data?.truncated} onClose={onClose} />
}

/** 本会话工作区的改动；side 是宽屏上和会话并排的那一栏 */
export function ChangesSheet({ client, sessionId, rev, side, onClose }: { client: RemoteClient; sessionId: string; rev: unknown; side: boolean; onClose: () => void }): ReactElement {
  const { data, error } = usePatch<RemoteSessionDiff>(() => client.diff(sessionId), sessionId, rev)
  const files = data?.files.map((f): PatchFile => {
    const parts = f.patch ? splitPatch(f.patch) : []
    return {
      path: f.path, status: f.status, added: f.added ?? 0, removed: f.removed ?? 0, lines: parts.flatMap((part) => part.lines),
      omitted: f.omitted ?? parts.find((part) => part.omitted)?.omitted
    }
  }) ?? null
  return <PatchView side={side} title={data ? `${data.total} 个文件` : '改动'} sub={data?.branch ?? undefined} files={files} error={error} truncated={data?.truncated} onClose={onClose} />
}
