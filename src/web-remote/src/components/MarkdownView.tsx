import { memo, useState, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkCjkFriendly from 'remark-cjk-friendly'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import { remarkCjkAutolinkBoundary } from '@shared/markdown-autolink'
import { Check, Copy, WrapText } from '@icons'
import { Btn } from './DesktopUi'

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return extractText((node as { props?: { children?: ReactNode } }).props?.children)
  }
  return ''
}

// 结构照桌面端 .v3-code：语言名、自动换行、复制代码
function CodeBlock({ className, children }: { className?: string; children?: ReactNode }): ReactElement {
  const [copied, setCopied] = useState(false)
  const [wrap, setWrap] = useState(true)
  const lang = /language-([\w+-]+)/.exec(className ?? '')?.[1] ?? 'text'
  const onCopy = (): void => {
    void navigator.clipboard?.writeText(extractText(children)).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="v3-code" data-lang={lang}>
      <div className="v3-code-head">
        <span className="v3-code-lang">{lang}</span>
        <span className="v3-code-sp" />
        <Btn variant="ghost" size="sm" icon className="v3-code-act" aria-label="自动换行" aria-pressed={wrap} onClick={() => setWrap((v) => !v)}>
          <WrapText size={14} />
        </Btn>
        <Btn variant="ghost" size="sm" icon className="v3-code-act" aria-label={copied ? '已复制' : '复制代码'} onClick={onCopy}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </Btn>
      </div>
      <pre className={wrap ? 'wrap' : undefined}>
        <code className={className}>{children}</code>
      </pre>
    </div>
  )
}

export const MarkdownView = memo(function MarkdownView({ text }: { text: string }): ReactElement {
  return (
    <div className="v3-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkCjkAutolinkBoundary, remarkMath, remarkCjkFriendly]}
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
            return (
              <div className="v3-md-table-wrap">
                <table>{children}</table>
              </div>
            )
          },
          a({ href, children }) {
            const safe = href && /^(https?:|mailto:)/i.test(href) ? href : undefined
            return (
              <a href={safe} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            )
          }
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
