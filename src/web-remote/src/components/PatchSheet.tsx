import { useEffect, useState, type ReactElement } from 'react'
import type { RemoteSubagentPatch } from '@shared/remote-protocol'
import type { RemoteClient } from '../api/client'
import { splitPatch } from '../api/patch'
import { Sheet } from './ActionSheet'

/** 子 Agent 的改动内容，只看不改；合并和放弃仍在活动页 */
export function PatchSheet({ client, sessionId, runId, title, onClose }: { client: RemoteClient; sessionId: string; runId: string; title: string; onClose: () => void }): ReactElement {
  const [data, setData] = useState<RemoteSubagentPatch | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    client.subagentPatch(sessionId, runId).then(
      (res) => { if (current) setData(res) },
      (err) => { if (current) setError(err instanceof Error ? err.message : String(err)) }
    )
    return () => { current = false }
  }, [client, sessionId, runId])
  const files = data ? splitPatch(data.patch) : []
  return (
    <Sheet title={title} onClose={onClose} className="rw-patch-sheet">
      <div className="rw-picker-list rw-patch" data-testid="remote-patch">
        {error ? <div className="v3w-msg-error" role="alert">{error}</div> : null}
        {!data && !error ? <p>加载中…</p> : null}
        {data && !files.length ? <p>没有文字改动</p> : null}
        {files.map((file, index) => (
          <section key={index}>
            <h3>{file.path} <span className="v3w-diff-add">+{file.added}</span> <span className="v3w-diff-del">-{file.removed}</span></h3>
            <pre>{file.lines.map((line, i) => <span key={i} data-kind={line.kind}>{line.text || ' '}{'\n'}</span>)}</pre>
          </section>
        ))}
        {data?.truncated ? <p>内容较长，只显示前一部分，完整改动请在电脑上看。</p> : null}
      </div>
    </Sheet>
  )
}
