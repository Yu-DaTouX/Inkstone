import { common, createLowlight } from 'lowlight'
import type { LanguageFn } from 'highlight.js'
import awk from 'highlight.js/lib/languages/awk'
import clojure from 'highlight.js/lib/languages/clojure'
import cmake from 'highlight.js/lib/languages/cmake'
import dart from 'highlight.js/lib/languages/dart'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import dos from 'highlight.js/lib/languages/dos'
import elixir from 'highlight.js/lib/languages/elixir'
import erlang from 'highlight.js/lib/languages/erlang'
import fortran from 'highlight.js/lib/languages/fortran'
import fsharp from 'highlight.js/lib/languages/fsharp'
import glsl from 'highlight.js/lib/languages/glsl'
import gradle from 'highlight.js/lib/languages/gradle'
import groovy from 'highlight.js/lib/languages/groovy'
import haskell from 'highlight.js/lib/languages/haskell'
import http from 'highlight.js/lib/languages/http'
import julia from 'highlight.js/lib/languages/julia'
import latex from 'highlight.js/lib/languages/latex'
import lisp from 'highlight.js/lib/languages/lisp'
import matlab from 'highlight.js/lib/languages/matlab'
import nginx from 'highlight.js/lib/languages/nginx'
import nix from 'highlight.js/lib/languages/nix'
import ocaml from 'highlight.js/lib/languages/ocaml'
import powershell from 'highlight.js/lib/languages/powershell'
import properties from 'highlight.js/lib/languages/properties'
import protobuf from 'highlight.js/lib/languages/protobuf'
import scala from 'highlight.js/lib/languages/scala'
import scheme from 'highlight.js/lib/languages/scheme'
import tcl from 'highlight.js/lib/languages/tcl'
import vbscript from 'highlight.js/lib/languages/vbscript'
import verilog from 'highlight.js/lib/languages/verilog'
import vhdl from 'highlight.js/lib/languages/vhdl'
import vim from 'highlight.js/lib/languages/vim'
import rehypeHighlight from 'rehype-highlight'
import { visit } from 'unist-util-visit'
import type { Element, ElementContent, Root, Text } from 'hast'

export const HIGHLIGHT_MAX_CHARS = 20_000
export const HIGHLIGHT_MAX_LINES = 1_000
export const HIGHLIGHT_MAX_LINE_CHARS = 2_000

const LANGUAGE_ALIASES: Record<string, string[]> = {
  bash: ['sh', 'shell', 'zsh', 'fish', 'ksh', 'ash', 'dash', 'console'],
  dos: ['cmd', 'bat', 'batch', 'btm'],
  powershell: ['ps', 'ps1', 'psm1', 'psd1', 'pwsh'],
  typescript: ['ts', 'mts', 'cts', 'tsx'],
  javascript: ['js', 'mjs', 'cjs', 'jsx'],
  json: ['jsonc', 'json5', 'jsonl', 'ndjson'],
  xml: ['html', 'htm', 'xhtml', 'svg', 'vue', 'svelte', 'astro', 'xaml', 'plist'],
  scss: ['sass'],
  markdown: ['md', 'mdx'],
  yaml: ['yml'],
  ini: ['toml', 'conf', 'cfg', 'env'],
  dockerfile: ['docker'],
  protobuf: ['proto'],
  latex: ['tex'],
  glsl: ['hlsl', 'wgsl'],
  python: ['py', 'pyi', 'pyw'],
  rust: ['rs'],
  csharp: ['cs', 'c#'],
  fsharp: ['fs', 'fsx', 'f#'],
  cpp: ['c++', 'hpp', 'hh', 'hxx', 'cc', 'cxx'],
  go: ['golang'],
  kotlin: ['kt', 'kts'],
  ruby: ['rb'],
  vbscript: ['vbs'],
  plaintext: ['text', 'txt', 'plain', 'log']
}

// 仅打包常用与高实用度语言，避免把 highlight.js 全部 192 种语言打进首屏主包和 V8 堆
const EXTRA_LANGUAGES: Readonly<Record<string, LanguageFn>> = {
  awk,
  clojure,
  cmake,
  dart,
  dockerfile,
  dos,
  elixir,
  erlang,
  fortran,
  fsharp,
  glsl,
  gradle,
  groovy,
  haskell,
  http,
  julia,
  latex,
  lisp,
  matlab,
  nginx,
  nix,
  ocaml,
  powershell,
  properties,
  protobuf,
  scala,
  scheme,
  tcl,
  vbscript,
  verilog,
  vhdl,
  vim
}

const HIGHLIGHT_LANGUAGES: Readonly<Record<string, LanguageFn>> = { ...common, ...EXTRA_LANGUAGES }
let engine: ReturnType<typeof createLowlight> | null = null

function getEngine(): ReturnType<typeof createLowlight> {
  if (!engine) {
    engine = createLowlight(HIGHLIGHT_LANGUAGES)
    engine.registerAlias(LANGUAGE_ALIASES)
  }
  return engine
}

export interface HighlightLimits {
  maxChars: number
  maxLines: number
  maxLineChars: number
}

export const MESSAGE_HIGHLIGHT_LIMITS: HighlightLimits = {
  maxChars: HIGHLIGHT_MAX_CHARS,
  maxLines: HIGHLIGHT_MAX_LINES,
  maxLineChars: HIGHLIGHT_MAX_LINE_CHARS
}

export const FILE_HIGHLIGHT_LIMITS: HighlightLimits = { maxChars: 1_000_000, maxLines: 20_000, maxLineChars: 4_000 }

export function exceedsHighlightLimits(code: string, limits: HighlightLimits = MESSAGE_HIGHLIGHT_LIMITS): boolean {
  if (code.length > limits.maxChars) return true
  let lines = 1
  let lineStart = 0
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) !== 10) continue
    if (i - lineStart > limits.maxLineChars) return true
    lines += 1
    if (lines > limits.maxLines) return true
    lineStart = i + 1
  }
  return code.length - lineStart > limits.maxLineChars
}

export function highlightLanguage(lang: string | null | undefined): string | null {
  const name = (lang ?? '').trim().toLowerCase()
  if (!name) return null
  return getEngine().registered(name) ? name : null
}

export function highlightTree(code: string, lang: string | null | undefined, limits: HighlightLimits = MESSAGE_HIGHLIGHT_LIMITS): Root | null {
  const name = highlightLanguage(lang)
  if (!name || exceedsHighlightLimits(code, limits)) return null
  try {
    return getEngine().highlight(name, code, { prefix: 'hljs-' })
  } catch {
    return null
  }
}

function textOf(node: Element | ElementContent): string {
  if (node.type === 'text') return (node as Text).value
  if (node.type !== 'element') return ''
  return node.children.map(textOf).join('')
}

export function rehypeMarkOversizedCode() {
  return (tree: Root): void => {
    visit(tree, 'element', (node: Element, _index, parent) => {
      if (node.tagName !== 'code' || !parent || parent.type !== 'element' || parent.tagName !== 'pre') return
      if (!exceedsHighlightLimits(textOf(node))) return
      const list = Array.isArray(node.properties.className) ? [...node.properties.className] : []
      if (!list.includes('no-highlight')) list.push('no-highlight')
      node.properties.className = list
      node.properties.dataHighlight = 'plain'
    })
  }
}

export const highlightOptions = { detect: false, languages: HIGHLIGHT_LANGUAGES, aliases: LANGUAGE_ALIASES }

let messageHighlight: ReturnType<typeof rehypeHighlight> | null = null

export function rehypeMessageHighlight(): ReturnType<typeof rehypeHighlight> {
  messageHighlight ??= rehypeHighlight(highlightOptions)
  return messageHighlight
}

export { rehypeHighlight }
