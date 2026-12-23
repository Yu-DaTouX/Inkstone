import { memo, useState, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkCjkFriendly from 'remark-cjk-friendly'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import { remarkCjkAutolinkBoundary } from '@shared/markdown-autolink'
import { rehypeListMarkers } from '@shared/markdown-list-markers'
import { isLeadParagraph } from '@shared/markdown-paragraph'
import { rehypeTypingCaret } from '@shared/typing-caret'
import { WrapText } from '@icons'
import { Btn, CopyButton } from './DesktopUi'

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
  const [wrap, setWrap] = useState(true)
  const lang = /language-([\w+-]+)/.exec(className ?? '')?.[1] ?? 'text'
  return (
    <div className="v3-code" data-lang={lang}>
      <div className="v3-code-head">
        <span className="v3-code-lang">{lang}</span>
        <span className="v3-code-sp" />
        <Btn variant="ghost" size="sm" icon className="v3-code-act" aria-label="自动换行" aria-pressed={wrap} onClick={() => setWrap((v) => !v)}>
          <WrapText size={14} />
        </Btn>
        <CopyButton className="v3-code-act" text={extractText(children)} label="复制代码" />
      </div>
      <pre className={wrap ? 'wrap' : undefined}>
        <code className={className}>{children}</code>
      </pre>
    </div>
  )
}

// 本次页面会话内点过的外链图片，流式重渲染或重挂后不再退回占位
const loadedExternal = new Set<string>()

function MarkdownImage({ src, alt }: { src?: string; alt?: string }): ReactElement | null {
  const [, bump] = useState(0)
  if (!src) return null
  let url: URL
  try {
    url = new URL(src, location.href)
  } catch {
    return null
  }
  const img = (
    <img className="v3-md-image" loading="lazy" referrerPolicy="no-referrer" src={src} alt={alt ?? ''} />
  )
  if (url.protocol === 'data:' || url.protocol === 'blob:') return img
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.origin === location.origin || loadedExternal.has(url.href)) return img
  return (
    <button
      type="button"
      className="v3w-img-ph"
      title={url.href}
      onClick={(event) => {
        // 占位可能在链接里，点它只加载图片，不跟着跳转
        event.preventDefault()
        event.stopPropagation()
        loadedExternal.add(url.href)
        bump((n) => n + 1)
      }}
    >
      <span className="v3w-img-ph-host">{url.hostname}</span>
      {alt ? <span className="v3w-img-ph-alt">{alt}</span> : null}
    </button>
  )
}

export const MarkdownView = memo(function MarkdownView({ text, live = false }: { text: string; live?: boolean }): ReactElement {
  return (
    <div className="v3-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkCjkAutolinkBoundary, remarkMath, remarkCjkFriendly]}
        rehypePlugins={[rehypeListMarkers, rehypeKatex, [rehypeHighlight, { ignoreMissing: true }], ...(live ? [rehypeTypingCaret] : [])]}
        components={{
          p({ node, children }) {
            return <p data-lead={isLeadParagraph(node) ? '' : undefined}>{children}</p>
          },
          img({ src, alt }) {
            return <MarkdownImage src={src} alt={alt} />
          },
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
              <a className="v3-md-link" data-link-kind={safe ? 'url' : undefined} href={safe} target="_blank" rel="noopener noreferrer">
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
