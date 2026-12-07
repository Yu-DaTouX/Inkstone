import { Fragment, useMemo, type JSX } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import type { Root } from 'hast'
import { highlightLanguage, highlightTree } from '../lib/code-highlight'
import { useShikiTree } from '../lib/shiki-highlight'
import './highlighted-code.css'

export function ShikiCode({ tree, className }: { tree: Root; className?: string }): JSX.Element {
  return (
    <code className={['yan-shiki', className ?? ''].filter(Boolean).join(' ')} data-highlight="shiki">
      {toJsxRuntime(tree, { Fragment, jsx, jsxs })}
    </code>
  )
}

export function HighlightedCode({ code, lang, className }: { code: string; lang?: string | null; className?: string }): JSX.Element {
  const shiki = useShikiTree(code, lang)
  const tree = useMemo(() => (shiki ? null : highlightTree(code, lang)), [shiki, code, lang])
  if (shiki) return <ShikiCode tree={shiki} className={className} />
  const known = highlightLanguage(lang)
  const classes = ['hljs', known ? `language-${known}` : '', className ?? ''].filter(Boolean).join(' ')
  return (
    <code className={classes} data-highlight={tree ? 'on' : 'plain'}>
      {tree ? toJsxRuntime(tree, { Fragment, jsx, jsxs }) : code}
    </code>
  )
}
