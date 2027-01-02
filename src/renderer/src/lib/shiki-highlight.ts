import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { DiffsHighlighter, ThemedToken } from '@pierre/diffs'
import type { ElementContent, Root } from 'hast'
import { exceedsHighlightLimits, MESSAGE_HIGHLIGHT_LIMITS } from './code-highlight'
import { registerMemoryTrimmer } from './memory-trim'
import { finishInSlices, SlicedDocument, type GrowingDocument } from './shiki-slices'

type DiffsModule = typeof import('@pierre/diffs')

// 主线程只用 shiki-js：WASM 后端要 CSP 放开 wasm-unsafe-eval；diff 视图在 worker 里各自持有高亮器，互不冲突。
const HIGHLIGHTER = 'shiki-js' as const
const THEME = 'yan-syntax'

const syn = (name: string): string => `var(--syn-${name})`

// 颜色只引用语法令牌，三套主题切换不用重新分词；作用域按 highlight.js 旧配色的归类对齐，避免回退与正式结果换色。
export const YAN_SYNTAX_THEME = {
  name: THEME,
  type: 'dark',
  fg: 'var(--fg)',
  bg: 'transparent',
  colors: { 'editor.foreground': 'var(--fg)', 'editor.background': 'transparent' },
  tokenColors: [
    { settings: { foreground: 'var(--fg)' } },
    { scope: ['comment', 'punctuation.definition.comment', 'string.comment'], settings: { foreground: syn('comment'), fontStyle: 'italic' } },
    { scope: ['keyword', 'storage', 'storage.type', 'storage.modifier', 'keyword.control', 'keyword.operator.new', 'keyword.operator.expression', 'keyword.operator.logical.python', 'variable.language.this', 'variable.language.self', 'variable.language.super'], settings: { foreground: syn('keyword') } },
    { scope: ['keyword.operator', 'punctuation', 'meta.brace', 'punctuation.separator', 'punctuation.terminator', 'punctuation.accessor'], settings: { foreground: syn('punct') } },
    { scope: ['string', 'string.template', 'punctuation.definition.string', 'string.regexp', 'constant.character.escape', 'markup.inline.raw', 'markup.raw'], settings: { foreground: syn('string') } },
    { scope: ['punctuation.definition.template-expression', 'punctuation.section.embedded'], settings: { foreground: syn('keyword') } },
    { scope: ['constant.numeric', 'constant.language', 'constant.other', 'support.constant', 'constant.character', 'markup.list.numbered', 'punctuation.definition.list'], settings: { foreground: syn('number') } },
    { scope: ['entity.name.function', 'support.function', 'meta.function-call entity.name.function', 'entity.name.section', 'markup.heading', 'entity.name.command'], settings: { foreground: syn('function') } },
    { scope: ['entity.name.type', 'entity.name.class', 'entity.name.namespace', 'entity.other.inherited-class', 'support.type', 'support.class', 'storage.type.primitive', 'storage.type.built-in', 'entity.name.type.module'], settings: { foreground: syn('type') } },
    { scope: ['entity.name.tag', 'variable.other.constant', 'variable.other.enummember', 'support.variable', 'variable.language', 'variable.other.env', 'variable.other.normal.shell', 'punctuation.definition.variable'], settings: { foreground: syn('variable') } },
    { scope: ['entity.other.attribute-name', 'support.type.property-name', 'meta.object-literal.key', 'variable.parameter', 'meta.mapping.key string', 'entity.name.tag.yaml', 'support.type.property-name.json', 'keyword.other.definition.ini', 'entity.name.label'], settings: { foreground: syn('attr') } },
    { scope: ['meta.decorator', 'entity.name.function.decorator', 'punctuation.decorator', 'meta.preprocessor', 'keyword.control.directive', 'meta.attribute', 'entity.name.function.preprocessor', 'meta.embedded.expression punctuation'], settings: { foreground: syn('meta') } },
    { scope: ['markup.inserted', 'punctuation.definition.inserted', 'meta.diff.header.to-file'], settings: { foreground: 'var(--add)' } },
    { scope: ['markup.deleted', 'punctuation.definition.deleted', 'meta.diff.header.from-file'], settings: { foreground: 'var(--del)' } },
    { scope: ['meta.diff.range', 'meta.diff.header'], settings: { foreground: syn('meta') } },
    { scope: ['markup.bold'], settings: { fontStyle: 'bold' } },
    { scope: ['markup.italic'], settings: { fontStyle: 'italic' } },
    { scope: ['markup.underline.link', 'string.other.link'], settings: { foreground: 'var(--accent-t)' } }
  ]
}

const PLAIN = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'log', 'output'])

let modulePromise: Promise<DiffsModule> | null = null
let resolvedModule: DiffsModule | null = null
let highlighter: DiffsHighlighter | null = null
const loaded = new Set<string>()
const failed = new Set<string>()
const loading = new Map<string, Promise<void>>()
// 已经完整分词过一段的语言：正则都编译好了，再遇到可以当场做完
const warm = new Set<string>()
const listeners = new Set<() => void>()

function loadModule(): Promise<DiffsModule> {
  modulePromise ??= import('@pierre/diffs').then((mod) => {
    mod.registerCustomTheme(THEME, () => Promise.resolve(YAN_SYNTAX_THEME as never), 'textmate')
    resolvedModule = mod
    return mod
  })
  return modulePromise
}

export function shikiLanguage(lang: string | null | undefined): string | null {
  const name = (lang ?? '').trim().toLowerCase()
  return PLAIN.has(name) ? null : name
}

export function loadShikiLanguage(lang: string): Promise<void> {
  if (loaded.has(lang) || failed.has(lang)) return Promise.resolve()
  const existing = loading.get(lang)
  if (existing) return existing
  const task = loadModule()
    .then((mod) => mod.getSharedHighlighter({ themes: [THEME], langs: [lang as never], preferredHighlighter: HIGHLIGHTER }))
    .then(
      (instance) => {
        highlighter = instance
        loaded.add(lang)
      },
      () => {
        failed.add(lang)
      }
    )
    .finally(() => {
      loading.delete(lang)
      for (const listener of listeners) listener()
    })
  loading.set(lang, task)
  return task
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function readyHighlighter(lang: string | null): DiffsHighlighter | null {
  return lang && highlighter && !highlighter.isDisposed && loaded.has(lang) ? highlighter : null
}

type Line = ElementContent

function documentOf(lines: Line[]): Root {
  return { type: 'root', children: lines.flatMap((line, i) => (i === 0 ? [line] : [{ type: 'text' as const, value: '\n' }, line])) }
}

const CACHE_MAX_ENTRIES = 160
const CACHE_MAX_CHARS = 1_200_000
const cache = new Map<string, Root>()
let cachedChars = 0

registerMemoryTrimmer((reason) => {
  cache.clear()
  cachedChars = 0
  if (reason !== 'idle' || loading.size > 0) return
  const instance = highlighter
  if (!instance) return
  highlighter = null
  loaded.clear()
  failed.clear()
  warm.clear()
  try {
    if (resolvedModule && 'disposeHighlighter' in resolvedModule && typeof resolvedModule.disposeHighlighter === 'function') {
      ;(resolvedModule.disposeHighlighter as () => void)()
    } else if (!instance.isDisposed) {
      instance.dispose()
    }
  } catch {
  }
})

function cacheGet(key: string): Root | undefined {
  const hit = cache.get(key)
  if (!hit) return undefined
  cache.delete(key)
  cache.set(key, hit)
  return hit
}

function cacheSet(key: string, value: Root): void {
  if (cache.has(key)) return
  cache.set(key, value)
  cachedChars += key.length
  while (cache.size > CACHE_MAX_ENTRIES || cachedChars > CACHE_MAX_CHARS) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
    cachedChars -= oldest.length
  }
}

export function fullDocument(mod: DiffsModule, instance: DiffsHighlighter, code: string, lang: string): Root {
  const result = instance.codeToTokens(code, { lang, theme: THEME })
  return documentOf(mod.renderTokenLines(result.tokens, {}))
}

export interface IncrementalDocument extends GrowingDocument {
  (code: string): Root
}

// 流式代码块只给新增部分分词：已完成的行保持节点身份，只有最后一行随增量替换。
export function createIncrementalDocument(mod: DiffsModule, instance: DiffsHighlighter, lang: string): IncrementalDocument {
  const options = { lang, theme: THEME }
  let tokenizer: ReturnType<DiffsHighlighter['createStreamTokenizer']> | undefined
  let previous = ''
  let line: ThemedToken[] = []
  let unstable: ThemedToken[] = []
  const completed: Line[] = []
  const dispose = (): void => {
    tokenizer?.dispose()
    tokenizer = undefined
    previous = ''
    line = []
    unstable = []
    completed.length = 0
  }
  const feed = (code: string): boolean => {
    if (code.includes('\r', code.startsWith(previous) ? previous.length : 0)) {
      dispose()
      return false
    }
    if (!code.startsWith(previous)) dispose()
    tokenizer ??= instance.createStreamTokenizer(options)
    const update = tokenizer.enqueue(code.slice(previous.length))
    if (update instanceof Promise) {
      dispose()
      void update.catch(() => {})
      return false
    }
    previous = code
    for (const token of update.stable) {
      if (token.content === '\n') {
        completed.push(...mod.renderTokenLines([line], {}))
        line = []
      } else line.push(token)
    }
    unstable = update.unstable
    return true
  }
  const root = (): Root => documentOf([...completed, ...mod.renderTokenLines([[...line, ...unstable]], {})])
  const run = (code: string): Root => feed(code) ? root() : fullDocument(mod, instance, code, lang)
  return Object.assign(run, { feed, root, dispose })
}

/** Shiki 结果；语言未就绪、还在后台分词、超出限制或分词失败时返回 null，调用方显示 highlight.js 回退。 */
export function useShikiTree(source: string, lang: string | null | undefined, streaming = false): Root | null {
  // 末尾换行会多出一个空行节点；去掉后流式增量仍满足前缀关系。
  const code = source.endsWith('\n') ? source.slice(0, -1) : source
  const name = shikiLanguage(lang)
  const instance = useSyncExternalStore(subscribe, () => readyHighlighter(name), () => null)
  useEffect(() => {
    if (name && !instance) void loadShikiLanguage(name)
  }, [name, instance])
  const incremental = useMemo(
    () => (streaming && instance && name && resolvedModule ? createIncrementalDocument(resolvedModule, instance, name) : null),
    [streaming, instance, name]
  )
  useEffect(() => () => incremental?.dispose(), [incremental])
  const settled = useMemo<{ tree: Root | null; rest: SlicedDocument | null }>(() => {
    if (!instance || !name || !resolvedModule || exceedsHighlightLimits(code, MESSAGE_HIGHLIGHT_LIMITS)) return { tree: null, rest: null }
    try {
      if (incremental) {
        const tree = incremental(code)
        warm.add(name)
        return { tree, rest: null }
      }
      const key = `${name}\u0000${code}`
      const hit = cacheGet(key)
      if (hit) return { tree: hit, rest: null }
      // 语言刚加载好，头一段要现编译几百条正则，几百毫秒压在一次渲染里会卡住界面：回退样式先留着，到后台一行行做
      const text = code.replaceAll('\r\n', '\n')
      if (!warm.has(name) && !text.includes('\r')) return { tree: null, rest: new SlicedDocument(createIncrementalDocument(resolvedModule, instance, name), text) }
      const tree = fullDocument(resolvedModule, instance, code, name)
      cacheSet(key, tree)
      return { tree, rest: null }
    } catch {
      return { tree: null, rest: null }
    }
  }, [code, name, instance, incremental])
  const [late, setLate] = useState<{ of: SlicedDocument; tree: Root } | null>(null)
  const rest = settled.rest
  useEffect(() => {
    if (!rest || !name) return
    return finishInSlices(rest, (tree) => {
      if (!tree) return
      warm.add(name)
      cacheSet(`${name}\u0000${code}`, tree)
      setLate({ of: rest, tree })
    })
  }, [rest, name, code])
  return settled.tree ?? (rest && late?.of === rest ? late.tree : null)
}
