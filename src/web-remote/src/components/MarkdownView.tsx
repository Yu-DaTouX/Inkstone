import { memo, useState, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkCjkFriendly from 'remark-cjk-friendly'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'

function CodeBlock({ className, children }: { className?: string; children?: ReactNode }): ReactElement {
  const [copied, setCopied] = useState(false)
  const langMatch = /language-([\w+-]+)/.exec(className ?? '')
  const lang = langMatch?.[1] ?? 'text'
  const extractText = (node: ReactNode): string => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(extractText).join('')
    if (node && typeof node === 'object' && 'props' in node) {
      return extractText((node as { props?: { children?: ReactNode } }).props?.children)
    }
    return ''
  }
  const onCopy = (): void => {
    const text = extractText(children)
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="rw-code-block">
      <div className="rw-code-head">
        <span>{lang}</span>
        <button type="button" className="v3w-btn sm" onClick={onCopy} style={{ height: 22, padding: '0 8px' }}>
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre>
        <code className={className}>{children}</code>
      </pre>
    </div>
  )
}

export const MarkdownView = memo(function MarkdownView({ text }: { text: string }): ReactElement {
  return (
    <div className="v3w-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath, remarkCjkFriendly]}
        rehypePlugins={[rehypeKatex, [rehypeHighlight, { ignoreMissing: true }]]}
        components={{
          pre({ children }) {
            const first = Array.isArray(children) ? children[0] : children
            if (first && typeof first === 'object' && 'props' in first) {
              const props = (first as { props?: { className?: string; children?: ReactNode } }).props
              return <CodeBlock className={props?.className}>{props?.children}</CodeBlock>
            }
            return <pre>{children}</pre>
          },
          table({ children }) {
            return <div className="rw-table-wrap"><table>{children}</table></div>
          },
          a({ href, children }) {
            const safe = href && /^(https?:|mailto:)/i.test(href) ? href : undefined
            return <a href={safe} target="_blank" rel="noopener noreferrer">{children}</a>
          }
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
