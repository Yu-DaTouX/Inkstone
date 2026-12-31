import { createContext, Fragment, useContext, memo, startTransition, useEffect, useMemo, useRef, useState, useSyncExternalStore, type AnchorHTMLAttributes, type ClassAttributes, type CSSProperties, type JSX, type ReactNode } from 'react'
import ReactMarkdown, { type ExtraProps, type Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly'
import { BookOpen, CircleDot, Folder, FolderGit2, GitCommitHorizontal, GitPullRequest, Globe, SquareTerminal, WrapText } from '../../ui/icons'
import { Button, IconButton } from '../../ui'
import { FileTypeIcon } from '../../ui/FileTypeIcon'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { textArrivedWithin } from '../../state/text-arrival'
import { pick } from '../../../../shared/ui-lang'
import { classifyLink, type LinkTarget } from '../../../../shared/links'
import { fileUrl as toFileUrl } from '../../../../shared/file-url'
import { isVisualBlockLang } from '../../../../shared/visual-blocks'
import { remarkCjkAutolinkBoundary } from '../../../../shared/markdown-autolink'
import { rehypeMessageHighlight, rehypeMarkOversizedCode } from '../../lib/code-highlight'
import { registerMemoryTrimmer } from '../../lib/memory-trim'
import { useShikiTree } from '../../lib/shiki-highlight'
import { ShikiCode } from '../../patterns/HighlightedCode'
import { MessageImage } from './Image'
import { RemoteImage, useInRemoteImageGroup } from './RemoteImage'
import { Icon } from './Icon'
import { VisualFence } from '../artifacts/VisualFence'
import { MermaidBlock } from '../artifacts/MermaidBlock'
import { WidgetIdentityContext, useMarkdownIdentity } from '../artifacts/widget-lifecycle'
import { hasUnclosedFence, prepareStreamingMarkdown, splitMarkdownBlocks } from './markdown-blocks'
import { markdownCacheKey } from './markdown-cache-key'
import { createMarkdownPathCache } from './markdown-path-cache'
import { MarkdownTable } from './MarkdownTable'
import { throttleTail, type TailHold } from './markdown-tail-throttle'
import { rehypeKbd } from './markdown-kbd'
import { rehypeImageRows } from './markdown-image-rows'
import { rehypeListMarkers } from '../../../../shared/markdown-list-markers'
import { FRESH_ARRIVAL_MS, useSmoothReveal } from './smooth-reveal'
import { mathLoadState, mathPlugins, needsMath, requestMath, subscribeMath, type MathPlugins } from './markdown-math'
import { htmlLoadState, htmlPlugins, requestHtml, subscribeHtml } from './markdown-html'
import { rehypeTypingCaret } from '../../../../shared/typing-caret'
import { isLeadParagraph, hastText } from '../../../../shared/markdown-paragraph'
import { openMessageMenu, type MessageMenuItem } from './message-menu'
import { useSessionText } from './text'
import { CitationLink, useCitation } from './web-search/citations'
import { clickUrl, doubleClickUrl } from './link-open'
import { openSessionCitation, resolveSessionCitation, type ResolvedSessionLink } from './open-session'
import { fillTerminalCommand, terminalCommandOf } from '../terminal/terminal-fill'
import { currentWorkspaceOwner } from '../workbench/use-owner'
import { focusInteractedTile } from '../../state/split-interaction'
import '../../patterns/highlighted-code.css'

type PluginList = NonNullable<Options['rehypePlugins']>

const MD_REMARK: NonNullable<Options['remarkPlugins']> = [remarkGfm, remarkCjkAutolinkBoundary, remarkCjkFriendly]
const MD_REHYPE_PLAIN: PluginList = [rehypeKbd, rehypeListMarkers, rehypeImageRows]
const MD_REHYPE: PluginList = [...MD_REHYPE_PLAIN, rehypeMarkOversizedCode, rehypeMessageHighlight]

const pluginCache = new Map<string, { remark: NonNullable<Options['remarkPlugins']>; rehype: PluginList }>()

function pluginsFor(highlight: boolean, math: MathPlugins | null, html: PluginList | null = null): { remark: NonNullable<Options['remarkPlugins']>; rehype: PluginList } {
  const key = `${highlight ? 1 : 0}${math ? 1 : 0}${html ? 1 : 0}`
  let hit = pluginCache.get(key)
  if (!hit) {
    const lead: PluginList = html ?? []
    const base = highlight ? MD_REHYPE : MD_REHYPE_PLAIN
    hit = math
      ? { remark: [...MD_REMARK, ...math.remark], rehype: [...lead, ...math.rehype, ...base] }
      : { remark: MD_REMARK, rehype: html ? [...lead, ...base] : base }
    pluginCache.set(key, hit)
  }
  return hit
}

function useMathFor(text: string): { needed: boolean; plugins: MathPlugins | null } {
  const enabled = useStore((st) => st.settings?.renderMath !== false)
  const needed = useMemo(() => enabled && needsMath(text), [enabled, text])
  const state = useSyncExternalStore(subscribeMath, mathLoadState, mathLoadState)
  useEffect(() => {
    if (needed) requestMath()
  }, [needed])
  return { needed, plugins: needed && state === 'ready' ? mathPlugins() : null }
}

function useHtmlFor(allowHtml: boolean): { needed: boolean; plugins: PluginList | null } {
  const state = useSyncExternalStore(subscribeHtml, htmlLoadState, htmlLoadState)
  useEffect(() => {
    if (allowHtml) requestHtml()
  }, [allowHtml])
  return { needed: allowHtml, plugins: allowHtml && state === 'ready' ? (htmlPlugins() as PluginList | null) : null }
}

function copyText(text: string): void {
  void navigator.clipboard.writeText(text).catch(() => undefined)
}

const MD_CACHE_LIMIT = 120
const MD_CACHE_TOTAL_CHARS = 600_000
const MD_CACHE_ENTRY_CHARS = 200_000
const mdCache = new Map<string, React.ReactElement>()
let mdCacheChars = 0

registerMemoryTrimmer((reason) => {
  mdCache.clear()
  mdCacheChars = 0
  if (reason === 'idle') pathStats.clear()
})
function mdCacheSet(text: string, element: React.ReactElement): void {
  const previous = mdCache.get(text)
  if (previous !== undefined) {
    mdCache.delete(text)
    mdCacheChars -= text.length
  }
  mdCache.set(text, element)
  mdCacheChars += text.length
  for (const key of mdCache.keys()) {
    if (mdCache.size <= MD_CACHE_LIMIT && mdCacheChars <= MD_CACHE_TOTAL_CHARS) break
    if (key === text) continue
    mdCache.delete(key)
    mdCacheChars -= key.length
  }
}

const NOT_A_LINK: LinkTarget = { kind: 'invalid', reason: 'empty' }

const MessageSourceCwd = createContext<string | undefined>(undefined)
const MarkdownLive = createContext(false)
const MarkdownOffset = createContext(0)
const MarkdownHtml = createContext(false)

type HastNode = { position?: { start?: { offset?: number } }; type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] }

function resolveAgainstCwd(path: string, cwd?: string): string {
  if (/^[a-zA-Z]:[\\/]|^[\\/]/.test(path) || !cwd) return path
  return `${cwd.replace(/[\\/]+$/, '')}/${path.replace(/^\.[\\/]/, '')}`
}

function isFolderPath(path: string): boolean {
  return /[\\/]$/.test(path)
}

function useLinkMenu(target: LinkTarget, sourceCwd?: string, folder?: string): ((event: React.MouseEvent) => void) | undefined {
  const tt = useSessionText()
  const openLink = useStore((s) => s.openLink)
  const previewFile = useStore((s) => s.previewFile)
  if (target.kind === 'invalid') return undefined
  return (event) => {
    const items: MessageMenuItem[] = folder
      ? [
          { id: 'open-folder', label: tt('menuOpenFolder'), run: () => void window.yan.openPath(folder) },
          { id: 'copy', label: tt('menuCopyPath'), run: () => copyText(folder) }
        ]
      : target.kind === 'url'
      ? [
          { id: 'open', label: tt('menuOpenLink'), run: () => void openLink(target.url, { target: 'builtin' }) },
          { id: 'external', label: tt('menuOpenExternal'), run: () => void window.yan.browser.openExternal(target.url) },
          { id: 'copy', label: tt('menuCopyLink'), run: () => copyText(target.url) }
        ]
      : target.kind === 'session'
      ? [
          { id: 'open-session', label: tt('menuOpenLink'), run: () => void openSessionCitation(target.sessionId, target.entryId) },
          { id: 'copy', label: tt('menuCopyLink'), run: () => copyText(target.entryId ? `inkstone-session:${target.sessionId}#${target.entryId}` : `inkstone-session:${target.sessionId}`) }
        ]
      : [
          { id: 'preview', label: tt('menuPreviewFile'), run: () => void previewFile(target.path, target.line, sourceCwd, target.lineEnd) },
          { id: 'reveal', label: tt('menuRevealFile'), run: () => void window.yan.revealPath(resolveAgainstCwd(target.path, sourceCwd)) },
          { id: 'copy', label: tt('menuCopyPath'), run: () => copyText(resolveAgainstCwd(target.path, sourceCwd)) }
        ]
    openMessageMenu(event, tt('menuLink'), items)
  }
}

type AnchorProps = ClassAttributes<HTMLAnchorElement> & AnchorHTMLAttributes<HTMLAnchorElement> & ExtraProps

const GITHUB_URL = /^https?:\/\/(?:www\.)?github\.com\/[^/\s]+\/[^/\s]+(\/(pull|issues|commit)\/)?/i

const SITE_ICON_ORIGIN = /^https?:\/\/[^/\s]+/i
const GITHUB_MARK = 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12'

function SiteLinkIcon({ url }: { url: string }): JSX.Element {
  const origin = SITE_ICON_ORIGIN.exec(url)?.[0].toLowerCase() ?? ''
  const github = /^https?:\/\/(?:www\.)?github\.com$/.test(origin)
  const [icon, setIcon] = useState<{ origin: string; src: string } | null>(null)
  const [failed, setFailed] = useState('')
  useEffect(() => {
    let current = true
    if (origin && !github) void window.yan?.searchOps?.siteIcon(`${origin}/`).then((src) => {
      if (current && src) setIcon({ origin, src })
    }).catch(() => undefined)
    return () => { current = false }
  }, [origin, github])
  if (github) return <svg viewBox="0 0 24 24" width={13} height={13} fill="currentColor" className="v3-md-link-icon" aria-hidden><path d={GITHUB_MARK} /></svg>
  const src = icon?.origin === origin && failed !== icon.src ? icon.src : null
  if (!src) return <Globe size={13} strokeWidth={1.75} className="v3-md-link-icon" aria-hidden />
  return <img src={src} alt="" width={13} height={13} draggable={false} className="v3-md-link-icon v3-md-link-favicon" onError={() => setFailed(src)} />
}

function UrlLinkIcon({ url }: { url: string }): JSX.Element {
  const match = GITHUB_URL.exec(url)
  const Glyph = !match ? Globe : match[2] === 'pull' ? GitPullRequest : match[2] === 'issues' ? CircleDot : match[2] === 'commit' ? GitCommitHorizontal : FolderGit2
  return <Glyph size={13} strokeWidth={1.75} className="v3-md-link-icon" aria-hidden />
}

function LinkKindIcon({ target, folder, site }: { target: ReturnType<typeof classifyLink>; folder?: boolean; site?: boolean }): JSX.Element | null {
  if (folder) return <><Folder size={13} strokeWidth={1.75} className="v3-md-link-icon" aria-hidden />{'\u2060'}</>
  if (target.kind === 'session') return <><BookOpen size={14} strokeWidth={1.75} className="v3-md-link-icon" aria-hidden />{'\u2060'}</>
  if (target.kind === 'file') return <><FileLinkIcon path={target.path} />{'\u2060'}</>
  if (target.kind === 'url' && site && /^https?:/i.test(target.url)) return <><SiteLinkIcon url={target.url} />{'\u2060'}</>
  if (target.kind === 'url') return <><UrlLinkIcon url={target.url} />{'\u2060'}</>
  return null
}

function isPathLabel(label: string): boolean {
  return !!label && !/\s/.test(label) && (/[\\/]/.test(label) || /^[\w.@-]+\.[a-zA-Z0-9]{1,8}(?::\d+)?$/.test(label))
}

function FileLinkIcon({ path }: { path: string }): JSX.Element {
  if (isFolderPath(path)) return <Folder size={13} strokeWidth={1.75} className="v3-md-link-icon" aria-hidden />
  const base = path.split(/[\\/]/).filter(Boolean).pop() ?? path
  return <FileTypeIcon name={base} size={14} className="v3-md-link-icon" />
}

type ResolvedPath = { abs: string; directory: boolean }
const pathStats = createMarkdownPathCache<ResolvedPath>()

function statKnown(key: string, path: string, cwd?: string): Promise<ResolvedPath | null> {
  return pathStats.load(key, () => {
    const stat = window.yan?.statPreview
    if (typeof stat !== 'function') return Promise.resolve(null)
    return stat(path, cwd).then((result): ResolvedPath | null => (result.ok ? { abs: result.abs || path, directory: false } : result.directory && result.abs ? { abs: result.abs, directory: true } : null), () => null)
  }, (result) => result.abs.length)
}

function useResolvedPath(path: string | null, cwd?: string): ResolvedPath | null {
  const key = path ? `${cwd ?? ''}|${path}` : ''
  const known = key ? pathStats.get(key) : undefined
  const settled = known !== undefined && !(known instanceof Promise)
  const [resolved, setResolved] = useState<{ key: string; abs: ResolvedPath | null } | null>(null)
  useEffect(() => {
    if (!path || settled) return undefined
    let alive = true
    void statKnown(key, path, cwd).then((abs) => {
      if (alive) setResolved({ key, abs })
    })
    return () => { alive = false }
  }, [key, settled, path, cwd])
  if (settled) return known as ResolvedPath | null
  return resolved?.key === key ? resolved.abs : null
}

function pathPieces(children: ReactNode): ReactNode {
  if (typeof children !== 'string' || /\s/.test(children) || !/[\\/]./.test(children)) return children
  const parts = children.split(/(?<=[\\/])/)
  return parts.map((part, index) => (
    <Fragment key={index}>
      {index ? <wbr /> : null}
      <span className="v3-md-path-part">{part}</span>
    </Fragment>
  ))
}

function wrapsOnlyImages(node?: HastNode): boolean {
  const children = node?.children ?? []
  const pictures = children.filter((child) => child.type === 'element' && (child.tagName === 'img' || child.tagName === 'picture'))
  return pictures.length > 0 && children.every((child) => pictures.includes(child) || (child.type === 'text' && !child.value?.trim()))
}

function SessionCitationAnchor({ sessionId, entryId, children, onContextMenu }: {
  sessionId: string
  entryId?: string
  children?: ReactNode
  onContextMenu?: (event: React.MouseEvent) => void
}): JSX.Element {
  useI18n()
  const [info, setInfo] = useState<ResolvedSessionLink | null>(null)
  useEffect(() => {
    let alive = true
    void resolveSessionCitation(sessionId).then((res) => { if (alive) setInfo(res) })
    return () => { alive = false }
  }, [sessionId])
  const label = textOf(children).trim()
  const rawLinkLabel = !label || /^inkstone-session:/i.test(label)
  const deleted = info !== null && !info.exists
  const display = deleted
    ? pick('来源会话已删除', 'Source session deleted')
    : info?.exists && rawLinkLabel
      ? info.title
      : children
  const title = deleted
    ? pick('来源会话已删除', 'Source session was deleted')
    : info?.exists
      ? `${info.title}${entryId ? ` (#${entryId})` : ''}`
      : `inkstone-session:${sessionId}${entryId ? `#${entryId}` : ''}`
  return (
    <a
      href="#"
      className={`v3-md-link ${deleted ? 'blocked' : ''}`}
      data-link-kind="session"
      title={title}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!deleted) void openSessionCitation(sessionId, entryId)
      }}
      onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation() }}
      onAuxClick={(e) => e.preventDefault()}
      onContextMenu={deleted ? undefined : onContextMenu}
    >
      <BookOpen size={14} strokeWidth={1.75} className="v3-md-link-icon" aria-hidden />{'\u2060'}
      {display}
    </a>
  )
}

function LinkAnchor({ href, children, ...rest }: AnchorProps): JSX.Element {
  const t = useT()
  const imageLink = useInRemoteImageGroup() && wrapsOnlyImages(rest.node as HastNode | undefined)
  const previewFile = useStore((s) => s.previewFile)
  const citation = useCitation(href)
  const ariaLabel = typeof rest['aria-label'] === 'string' ? rest['aria-label'] : undefined
  const sourceCwd = useContext(MessageSourceCwd)
  const siteIcons = useContext(MarkdownHtml)
  const target = classifyLink(href)
  const onContextMenu = useLinkMenu(target, sourceCwd)
  if (citation) return <CitationLink citation={citation} />
  if (target.kind === 'session') {
    return <SessionCitationAnchor sessionId={target.sessionId} entryId={target.entryId} onContextMenu={onContextMenu}>{children}</SessionCitationAnchor>
  }
  if (typeof href === 'string' && href.startsWith('#')) {
    const anchorId = typeof rest['id'] === 'string' ? rest['id'] : undefined
    const describedBy = typeof rest['aria-describedby'] === 'string' ? rest['aria-describedby'] : undefined
    return (
      <a
        href={href}
        id={anchorId}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        className="v3-md-link v3-md-anchor"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </a>
    )
  }

  const onClick = (e: React.MouseEvent): void => {
    if (target.kind === 'url') { clickUrl(e, target.url); return }
    e.preventDefault()
    e.stopPropagation()
    if (target.kind === 'file' && isFolderPath(target.path)) { if (e.detail <= 1) void window.yan.openPath(resolveAgainstCwd(target.path, sourceCwd)) }
    else if (target.kind === 'file') void previewFile(target.path, target.line, sourceCwd, target.lineEnd)
  }
  const onDoubleClick = (e: React.MouseEvent): void => {
    if (target.kind === 'url') { doubleClickUrl(e, target.url); return }
    e.preventDefault()
    e.stopPropagation()
    if (target.kind === 'file' && !isFolderPath(target.path)) void window.yan.revealPath(resolveAgainstCwd(target.path, sourceCwd))
  }

  const label = textOf(children).trim()
  const pathLabel = target.kind === 'file' && isPathLabel(label)
  const plain = typeof children === 'string' || (Array.isArray(children) && children.length === 1 && typeof children[0] === 'string')
  const title =
    target.kind === 'file'
      ? (() => {
          const full = resolveAgainstCwd(target.path, sourceCwd)
          return target.line ? `${full}:${target.line}${target.lineEnd ? `-${target.lineEnd}` : ''}` : full
        })()
      : target.kind === 'invalid'
        ? t('link.blocked')
        : target.url

  return (
    <a
      href={target.kind === 'url' ? target.url : '#'}
      className={`v3-md-link ${target.kind === 'invalid' ? 'blocked' : ''}`}
      data-link-kind={target.kind}
      data-short={label.length <= SHORT_LINK_CHARS ? '' : undefined}
      data-path-label={pathLabel ? '' : undefined}
      data-github={target.kind === 'url' && GITHUB_URL.test(target.url) ? '' : undefined}
      data-line={target.kind === 'file' && target.line ? String(target.line) : undefined}
      data-line-end={target.kind === 'file' && target.lineEnd ? String(target.lineEnd) : undefined}
      title={target.kind === 'invalid' ? title : `${title}\n${t(target.kind === 'url' ? 'link.urlHint' : isFolderPath(target.path) ? 'link.folderHint' : 'link.dblclickHint')}`}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onAuxClick={(e) => e.preventDefault()}
      onContextMenu={onContextMenu}
    >
      {imageLink || (siteIcons && wrapsOnlyImages(rest.node as HastNode | undefined)) ? null : <LinkKindIcon target={target} site={siteIcons} />}
      {pathLabel && plain ? pathPieces(label) : children}
    </a>
  )
}

const SHORT_LINK_CHARS = 24

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as { props: { children?: ReactNode } }).props.children)
  return ''
}

function sizeAttr(value: unknown): string | undefined {
  const match = typeof value === 'string' || typeof value === 'number' ? /^\s*(\d{1,5}(?:\.\d+)?)(%|px)?\s*$/.exec(String(value)) : null
  return match ? `${match[1]}${match[2] ?? 'px'}` : undefined
}

function MarkdownImage(props: { src?: string; alt?: string; width?: unknown }): JSX.Element | null {
  const html = useContext(MarkdownHtml)
  const alt = props.alt ?? ''
  const separator = html ? -1 : alt.lastIndexOf('|')
  const suffix = separator < 0 ? undefined : sizeAttr(alt.slice(separator + 1))
  const sized = suffix !== undefined && parseFloat(suffix) > 0
  const width = html ? sizeAttr(props.width) : sized ? suffix : undefined
  const image = <MarkdownImageBody src={props.src} alt={sized ? alt.slice(0, separator).trimEnd() : alt} />
  return width ? <span className="v3-md-sized" style={{ '--md-w': width } as CSSProperties}>{image}</span> : image
}

function MarkdownImageBody({ src, alt }: { src?: string; alt?: string }): JSX.Element | null {
  const sourceCwd = useContext(MessageSourceCwd)
  const target = classifyLink(src)
  if (target.kind === 'invalid' || target.kind === 'session') return alt ? <span className="v3-md-image-alt">{alt}</span> : null
  if (target.kind === 'url') {
    if (!/^https?:/i.test(target.url)) return null
    return <RemoteImage src={target.url} alt={alt} className="v3-md-image" />
  }
  const abs = /^[a-zA-Z]:[\\/]|^\//.test(target.path) || !sourceCwd
    ? target.path
    : `${sourceCwd.replace(/[\\/]+$/, '')}/${target.path.replace(/^\.[\\/]/, '')}`
  return <MessageImage src={toFileUrl(abs)} alt={alt} sourceCwd={sourceCwd} className="v3-md-image" />
}

function InlineCodeLink({ className, children }: { className?: string; children?: ReactNode }): JSX.Element {
  const t = useT()
  const openLink = useStore((s) => s.openLink)
  const previewFile = useStore((s) => s.previewFile)
  const sourceCwd = useContext(MessageSourceCwd)
  const text = typeof children === 'string' ? children : Array.isArray(children) && children.length === 1 && typeof children[0] === 'string' ? children[0] : null
  const candidate = text && !className && !/\s/.test(text.trim()) &&
    (/^(?:[a-zA-Z]:[\\/]|https?:\/\/|file:\/\/|inkstone-session:)/i.test(text.trim()) || /^[\w.@-][^:*?"<>|]*[\\/][^\\/]*\.[a-zA-Z0-9]{1,8}(?::\d+)?$/.test(text.trim()) || /^[\w.@-][^:*?"<>|]*[\\/]$/.test(text.trim()))
    ? classifyLink(text.trim())
    : null
  const resolved = useResolvedPath(candidate?.kind === 'file' ? candidate.path : null, sourceCwd)
  const folder = resolved?.directory ? resolved.abs : undefined
  const onContextMenu = useLinkMenu(candidate ?? NOT_A_LINK, sourceCwd, folder)
  if (!candidate || candidate.kind === 'invalid' || (candidate.kind === 'file' && !resolved)) return <code className={className}>{className ? children : pathPieces(children)}</code>
  const activate = (): void => {
    if (folder) void window.yan.openPath(folder)
    else if (candidate.kind === 'url') void openLink(candidate.url)
    else if (candidate.kind === 'session') void openSessionCitation(candidate.sessionId, candidate.entryId)
    else void previewFile(candidate.path, candidate.line, sourceCwd, candidate.lineEnd)
  }
  const open = (e: React.MouseEvent): void => {
    if (candidate.kind === 'url') { clickUrl(e, candidate.url); return }
    e.preventDefault()
    e.stopPropagation()
    if (folder && e.detail > 1) return
    activate()
  }
  const openExternally = (e: React.MouseEvent): void => {
    window.getSelection()?.removeAllRanges()
    if (candidate.kind === 'url') { doubleClickUrl(e, candidate.url); return }
    e.preventDefault()
    e.stopPropagation()
    if (folder || candidate.kind !== 'file') return
    void window.yan.revealPath(resolveAgainstCwd(candidate.path, sourceCwd))
  }
  const hint = t(folder ? 'link.folderHint' : candidate.kind === 'url' ? 'link.urlHint' : 'link.codeDblclickHint')
  const where = folder ?? (candidate.kind === 'file' ? resolved?.abs : undefined)
  return (
    <code className="v3-md-code-link" data-link-kind={candidate.kind} data-folder={folder ? '' : undefined} role="link" tabIndex={0} title={where ? `${where}\n${hint}` : hint} onClick={open} onDoubleClick={openExternally} onContextMenu={onContextMenu} onKeyDown={(event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
      activate()
    }}>
      <LinkKindIcon target={candidate} folder={!!folder} />
      {pathPieces(children)}
    </code>
  )
}

function codeLang(node?: HastNode): string | undefined {
  const code = node?.children?.find((child) => child.type === 'element' && child.tagName === 'code')
  const classes = Array.isArray(code?.properties?.className) ? code.properties.className as string[] : []
  return classes.find((c) => c.startsWith('language-'))?.slice('language-'.length)
}

function CodeBlock({ lang, source, children }: { lang?: string; source: string; children?: ReactNode }): JSX.Element {
  const t = useT()
  const tt = useSessionText()
  const insertIntoComposer = useStore((s) => s.insertIntoComposer)
  const sourceCwd = useContext(MessageSourceCwd)
  const identity = useContext(WidgetIdentityContext)
  const live = useContext(MarkdownLive)
  const readable = !lang || /^(?:md|markdown|text|txt|plain|plaintext)$/i.test(lang)
  const [reading, setReading] = useState(false)
  const wrapByDefault = useStore((st) => st.settings?.codeWrap !== false)
  const [wrapChoice, setWrap] = useState<boolean | null>(null)
  const wrap = wrapChoice ?? wrapByDefault
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const shiki = useShikiTree(source, lang, live)
  const copy = (): void => {
    void navigator.clipboard.writeText(source).then(
      () => { setFailed(false); setCopied(true); window.setTimeout(() => setCopied(false), 1600) },
      () => { setFailed(true); window.setTimeout(() => setFailed(false), 2000) }
    )
  }
  const command = live || typeof window.yan?.terminal?.write !== 'function' ? null : terminalCommandOf(lang, source)
  const fillTerminal = (): void => {
    if (!command) return
    focusInteractedTile()
    void fillTerminalCommand(currentWorkspaceOwner().key, command).then((result) => {
      if (result === 'filled') return
      copyText(command)
      useStore.getState().notify('warning', t(result === 'busy' ? 'code.terminalBusy' : 'code.terminalFailed'))
    })
  }
  const onContextMenu = (event: React.MouseEvent): void => {
    const text = source.replace(/\n$/, '')
    openMessageMenu(event, tt('menuCode'), [
      { id: 'copy', label: tt('menuCopyCode'), run: () => copyText(text) },
      { id: 'insert', label: tt('menuInsertCode'), run: () => insertIntoComposer(`\`\`\`${lang ?? ''}\n${text}\n\`\`\``) },
      ...(command ? [{ id: 'terminal', label: t('code.toTerminal'), run: fillTerminal }] : [])
    ])
  }
  return (
    <div className="v3-code" data-lang={lang || 'text'} onContextMenu={onContextMenu}>
      <div className="v3-code-head">
        <span className="v3-code-lang">{lang || 'text'}</span>
        <span className="v3-code-sp" />
        {readable ? (
          <Button variant="ghost" size="sm" aria-pressed={reading} onPress={() => setReading((v) => !v)}>
            {t(reading ? 'code.source' : 'code.reading')}
          </Button>
        ) : null}
        <IconButton
          variant="ghost"
          size="sm"
          className="v3-code-act"
          aria-pressed={wrap}
          aria-label={t('code.wrap')}
          isDisabled={reading}
          onPress={() => setWrap(!wrap)}
        >
          <WrapText size={14} aria-hidden />
        </IconButton>
        {command ? (
          <IconButton
            variant="ghost"
            size="sm"
            className="v3-code-act"
            aria-label={t('code.toTerminal')}
            tooltip={t('code.toTerminalHint')}
            onPress={fillTerminal}
            data-testid="code-to-terminal"
          >
            <SquareTerminal size={14} aria-hidden />
          </IconButton>
        ) : null}
        <IconButton
          variant="ghost"
          size="sm"
          className="v3-code-act"
          aria-label={copied ? t('code.copied') : failed ? t('code.copyFailed') : t('code.copy')}
          onPress={copy}
        >
          <Icon name={copied ? 'check' : 'copy'} size={14} />
        </IconButton>
      </div>
      {reading ? (
        <div className="v3-code-reading">
          <Markdown text={source} sourceCwd={sourceCwd} live={live} sessionId={identity?.sessionId} messageId={identity?.messageId} />
        </div>
      ) : <pre className={wrap ? 'wrap' : undefined}>{shiki ? <ShikiCode tree={shiki} className={lang ? `language-${lang}` : undefined} /> : children}</pre>}
    </div>
  )
}

function MarkdownPre({ node, children }: { node?: HastNode; children?: ReactNode }): JSX.Element {
  const t = useT()
  const live = useContext(MarkdownLive)
  const offset = useContext(MarkdownOffset)
  const lang = codeLang(node)
  const code = node?.children?.find((child) => child.type === 'element' && child.tagName === 'code')
  const source = code ? hastText(code) : ''
  if (lang && isVisualBlockLang(lang)) {
    const fallback = <CodeBlock lang={lang} source={source}>{children}</CodeBlock>
    if (lang === 'mermaid') {
      if (live) return <div className="v3-visual-pending" role="status">{t('vb.pending')}</div>
      return <MermaidBlock source={code ? hastText(code) : ''} fallback={fallback} />
    }
    return (
      <VisualFence
        lang={lang}
        text={code ? hastText(code) : ''}
        live={live}
        fallback={fallback}
        blockId={node?.position?.start?.offset === undefined ? '' : String(offset + node.position.start.offset)}
      />
    )
  }
  return <CodeBlock lang={lang} source={source}>{children}</CodeBlock>
}

function MarkdownParagraph({ node, children, align }: { node?: HastNode; children?: ReactNode; align?: string }): JSX.Element {
  const textAlign = align === 'center' || align === 'right' || align === 'left' ? align : undefined
  // Chromium repeatedly scans the rest of an unbroken token for overflow-wrap.
  // Localize the line breaking override to those tokens, keeping prose intact.
  if (typeof children === 'string' && children.length >= 1024) {
    const parts = children.split(/([A-Za-z0-9+/=]{1024,})/g)
    if (parts.length > 1) children = parts.map((part, index) => index % 2
      ? <span key={index} style={{ lineBreak: 'anywhere', overflowWrap: 'normal' }}>{part}</span>
      : part)
  }
  return <p style={textAlign ? { textAlign } : undefined} data-lead={isLeadParagraph(node) ? '' : undefined}>{children}</p>
}

const MD_COMPONENTS: Options['components'] = {
  a: LinkAnchor,
  p: MarkdownParagraph,
  img: MarkdownImage,
  input: MarkdownInput,
  code: InlineCodeLink,
  pre: MarkdownPre,
  table: MarkdownTable
}

function footnoteIndex(referenceIndex: number, rereferenceIndex: number): string {
  return `${referenceIndex + 1}${rereferenceIndex > 1 ? `-${rereferenceIndex}` : ''}`
}

function MarkdownInput({ node: _node, ...props }: JSX.IntrinsicElements['input'] & ExtraProps): ReactNode {
  const t = useT()
  if (props.type !== 'checkbox') return <input {...props} />
  return <input {...props} readOnly disabled aria-label={props.checked ? t('chat.taskDone') : t('chat.taskTodo')} />
}

function useFootnoteOptions(): NonNullable<Options['remarkRehypeOptions']> {
  const t = useT()
  return useMemo(
    () => ({
      footnoteLabel: t('chat.footnoteTitle'),
      footnoteBackLabel: (referenceIndex: number, rereferenceIndex: number) =>
        t('chat.footnoteBack', { index: footnoteIndex(referenceIndex, rereferenceIndex) })
    }),
    [t]
  )
}

const MD_URL_SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/
const MD_SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'file', 'inkstone-session'])

function markdownUrlTransform(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  const match = MD_URL_SCHEME.exec(trimmed)
  if (!match) return url
  // Preserve Windows drive paths (C:\...) and safe schemes including file:// so classifyLink can validate them.
  if (match[1].length === 1 && /^[a-zA-Z]:[\\/]/.test(trimmed)) return url
  return MD_SAFE_SCHEMES.has(match[1].toLowerCase()) ? url : ''
}

function MarkdownBody({ remark, rehype, text }: { remark: NonNullable<Options['remarkPlugins']>; rehype: PluginList; text: string }): JSX.Element {
  const remarkRehypeOptions = useFootnoteOptions()
  return (
    <ReactMarkdown remarkPlugins={remark} rehypePlugins={rehype} components={MD_COMPONENTS} remarkRehypeOptions={remarkRehypeOptions} urlTransform={markdownUrlTransform}>
      {text}
    </ReactMarkdown>
  )
}

const FENCE_LINE = /^\s*(```|~~~)/m
const CLOSED_HIGHLIGHT_CHARS = 4000
const CROSS_BLOCK_REFERENCE = /^ {0,3}\[[^\]]+\]:\s*\S/m

const LiveMarkdownBlock = memo(function LiveMarkdownBlock({ text, offset, highlight, math, html, caret }: { text: string; offset: number; highlight: boolean; math: MathPlugins | null; html: PluginList | null; caret: boolean }): JSX.Element {
  const plugins = pluginsFor(highlight, math, html)
  const rehype = caret ? [...plugins.rehype, rehypeTypingCaret] as PluginList : plugins.rehype
  const live = useContext(MarkdownLive)
  return (
    <MarkdownOffset.Provider value={offset}>
      <MarkdownLive.Provider value={live && hasUnclosedFence(text)}>
        <MarkdownBody remark={plugins.remark} rehype={rehype} text={text} />
      </MarkdownLive.Provider>
    </MarkdownOffset.Provider>
  )
})

function LiveMarkdown({ text, settled = false, math = null, html = null, caret = false, throttle = false }: { text: string; settled?: boolean; math?: MathPlugins | null; html?: PluginList | null; caret?: boolean; throttle?: boolean }): JSX.Element {
  const blockCache = useMemo(() => ({}), [])
  const split = useMemo(() => splitMarkdownBlocks(text, blockCache), [text, blockCache])
  const hold = useRef<TailHold | null>(null)
  const [, retry] = useState(0)
  let blocks = split
  let wait = 0
  const tail = split[split.length - 1]
  if (throttle && tail && !hasUnclosedFence(tail.text)) {
    const result = throttleTail(hold.current, tail, performance.now())
    hold.current = result.hold
    wait = result.wait
    if (result.text !== tail.text) blocks = [...split.slice(0, -1), { ...tail, text: result.text }]
  } else {
    hold.current = null
  }
  useEffect(() => {
    if (wait <= 0) return undefined
    const id = window.setTimeout(() => retry((n) => n + 1), wait)
    return () => window.clearTimeout(id)
  }, [wait, text])
  return (
    <div className="v3-prose">
      {blocks.map((block, index) => (
        <LiveMarkdownBlock
          key={block.offset}
          text={block.text}
          offset={block.offset}
          highlight={(settled || block.text.length <= CLOSED_HIGHLIGHT_CHARS) && FENCE_LINE.test(block.text) && !hasUnclosedFence(block.text)}
          math={math}
          html={html}
          caret={caret && index === blocks.length - 1}
        />
      ))}
    </div>
  )
}

function whenIdle(callback: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(callback, { timeout: 500 })
    return () => window.cancelIdleCallback(handle)
  }
  const handle = window.setTimeout(callback, 50)
  return () => window.clearTimeout(handle)
}

function parseMarkdown(text: string, math: MathPlugins | null, html: PluginList | null, footnotes: NonNullable<Options['remarkRehypeOptions']>): React.ReactElement {
  const plugins = pluginsFor(true, math, html)
  return <div className="v3-prose">{ReactMarkdown({ remarkPlugins: plugins.remark, rehypePlugins: plugins.rehype, components: MD_COMPONENTS, remarkRehypeOptions: footnotes, urlTransform: markdownUrlTransform, children: text })}</div>
}

export const Markdown = memo(function Markdown({
  text,
  sourceCwd,
  live = false,
  fresh = live,
  sessionId,
  messageId,
  allowHtml = false
}: {
  text: string
  sourceCwd?: string
  live?: boolean
  fresh?: boolean
  sessionId?: string | null
  messageId?: string | null
  allowHtml?: boolean
}): JSX.Element {
  const sessionCwd = useStore((s) => sessionId
    ? s.sessionRuntimes[sessionId]?.session?.cwd ?? s.sessions.find((item) => item.id === sessionId)?.cwd ?? (s.session?.sessionId === sessionId ? s.session.cwd : undefined)
    : s.session?.cwd)
  sourceCwd = sourceCwd || sessionCwd
  const startedAt = useStore((s) => {
    if (!live || !messageId) return undefined
    const id = messageId.replace(/[#:].*$/, '')
    const own = sessionId ? s.sessionRuntimes[sessionId]?.messages.findLast((m) => m.id === id) : undefined
    return (own ?? s.messages.findLast((m) => m.id === id))?.timestamp
  })
  const [arrived] = useState(() => live && fresh && !!messageId && textArrivedWithin(messageId.replace(/[#:].*$/, ''), FRESH_ARRIVAL_MS))
  const revealedText = useSmoothReveal(text, live, messageId ? `${sessionId ?? ''}|${messageId}` : null, fresh, startedAt, arrived)
  const draining = !live && revealedText.length < text.length
  const running = live || draining
  const tailCache = useMemo(() => running ? {} : undefined, [running])
  const renderedText = prepareStreamingMarkdown(running ? revealedText : text, running, tailCache)
  const { lang } = useI18n()
  const footnoteOptions = useFootnoteOptions()
  const math = useMathFor(renderedText)
  const html = useHtmlFor(allowHtml)
  const identity = useMarkdownIdentity(sessionId, messageId)
  const wasLive = useRef(false)
  if (running) wasLive.current = true
  const settling = !running && wasLive.current
  const keepLiveBlocks = settling && !CROSS_BLOCK_REFERENCE.test(renderedText)
  const [highlightReady, setHighlightReady] = useState(false)
  useEffect(() => {
    if (!settling) {
      setHighlightReady(false)
      return undefined
    }
    return whenIdle(() => startTransition(() => setHighlightReady(true)))
  }, [settling])

  if (running || hasUnclosedFence(renderedText)) {
    return (
      <WidgetIdentityContext.Provider value={identity}>
        <MessageSourceCwd.Provider value={sourceCwd}>
          <MarkdownLive.Provider value>
            <MarkdownHtml.Provider value={allowHtml}>
              <LiveMarkdown text={renderedText} math={math.plugins} html={html.plugins} caret={running} throttle={running} />
            </MarkdownHtml.Provider>
          </MarkdownLive.Provider>
        </MessageSourceCwd.Provider>
      </WidgetIdentityContext.Provider>
    )
  }

  if (keepLiveBlocks) {
    return (
      <WidgetIdentityContext.Provider value={identity}>
        <MessageSourceCwd.Provider value={sourceCwd}>
          <MarkdownLive.Provider value={false}>
            <MarkdownHtml.Provider value={allowHtml}>
              <LiveMarkdown text={renderedText} settled={highlightReady} math={math.plugins} html={html.plugins} />
            </MarkdownHtml.Provider>
          </MarkdownLive.Provider>
        </MessageSourceCwd.Provider>
      </WidgetIdentityContext.Provider>
    )
  }
  const cacheKey = (!math.needed || math.plugins) && (!html.needed || html.plugins) && renderedText.length <= MD_CACHE_ENTRY_CHARS
    ? markdownCacheKey({ lang, allowHtml: !!html.plugins, math: !!math.plugins, text: renderedText })
    : null
  let element = cacheKey === null ? undefined : mdCache.get(cacheKey)
  if (element && cacheKey !== null) {
    mdCache.delete(cacheKey)
    mdCache.set(cacheKey, element)
  } else {
    element = parseMarkdown(renderedText, math.plugins, html.plugins, footnoteOptions)
    if (cacheKey !== null) mdCacheSet(cacheKey, element)
  }
  return (
    <WidgetIdentityContext.Provider value={identity}>
      <MessageSourceCwd.Provider value={sourceCwd}>
        <MarkdownLive.Provider value={running}>
          <MarkdownHtml.Provider value={allowHtml}>{element}</MarkdownHtml.Provider>
        </MarkdownLive.Provider>
      </MessageSourceCwd.Provider>
    </WidgetIdentityContext.Provider>
  )
})
