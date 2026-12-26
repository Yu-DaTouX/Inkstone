import { useEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, foldService, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { changedText } from './editor-text'
import { Annotation, Compartment, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state'
import {
  crosshairCursor,
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  GutterMarker,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightWhitespace,
  keymap,
  lineNumbers,
  rectangularSelection,
  scrollPastEnd,
  WidgetType
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { editorLanguage } from './editor-language'
import { DEFAULT_FILE_VIEW_SETTINGS, type FileViewSettings } from '../preview/file-view-settings'
import { leadingColumns } from '../preview/code-lines'
import { commentQuoteLines } from '../preview/code-line-comment'
import { LineCommentCard, type LineCommentLabels } from '../preview/LineCommentCard'
import './editor.css'

export interface EditorComment {
  start: number
  end: number
  code: string
  text: string
}

export interface EditorTarget {
  line: number
  lineEnd?: number
  nonce?: number
}

interface CommentSpan {
  from: number
  to: number
}

const externalText = Annotation.define<string>()
const setCommentSpan = StateEffect.define<CommentSpan | null>()

class CommentHost extends WidgetType {
  constructor(private readonly attach: (host: HTMLElement | null) => void) {
    super()
  }
  eq(): boolean {
    return true
  }
  toDOM(): HTMLElement {
    const host = document.createElement('div')
    host.className = 'v3-editor-comment-host'
    host.contentEditable = 'false'
    this.attach(host)
    return host
  }
  destroy(): void {
    this.attach(null)
  }
  ignoreEvent(): boolean {
    return true
  }
}

function commentField(attach: (host: HTMLElement | null) => void): StateField<CommentSpan | null> {
  const field = StateField.define<CommentSpan | null>({
    create: () => null,
    update(value, tr) {
      for (const effect of tr.effects) if (effect.is(setCommentSpan)) value = effect.value
      if (value && tr.docChanged) value = { from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1) }
      return value
    },
    provide: (self) =>
      EditorView.decorations.compute([self], (state) => {
        const span = state.field(self)
        const builder = new RangeSetBuilder<Decoration>()
        if (!span) return builder.finish()
        const first = state.doc.lineAt(span.from)
        const last = state.doc.lineAt(Math.min(span.to, state.doc.length))
        for (let n = first.number; n <= last.number; n += 1) {
          builder.add(state.doc.line(n).from, state.doc.line(n).from, Decoration.line({ class: 'v3-editor-comment-line' }))
        }
        builder.add(last.to, last.to, Decoration.widget({ widget: new CommentHost(attach), block: true, side: 1 }))
        return builder.finish()
      })
  })
  return field
}

class PlusMarker extends GutterMarker {
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'v3-editor-comment-plus'
    el.textContent = '+'
    return el
  }
}
const PLUS = new PlusMarker()

const HIGHLIGHT = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: 'var(--syn-keyword)' },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: 'var(--syn-punct)' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--syn-string)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--syn-number)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName, tags.heading], color: 'var(--syn-function)' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--syn-type)' },
  { tag: [tags.propertyName, tags.attributeName], color: 'var(--syn-attr)' },
  { tag: [tags.tagName, tags.variableName], color: 'var(--syn-variable)' },
  { tag: [tags.meta, tags.processingInstruction], color: 'var(--syn-meta)' },
  { tag: [tags.link, tags.url], color: 'var(--accent)', textDecoration: 'underline' },
  { tag: [tags.invalid], color: 'var(--fail)' }
])

const indentFolding = foldService.of((state, lineStart) => {
  const line = state.doc.lineAt(lineStart)
  const tabSize = state.tabSize
  const indent = leadingColumns(line.text, tabSize)
  if (indent === null) return null
  let end = -1
  for (let number = line.number + 1; number <= state.doc.lines; number += 1) {
    const next = state.doc.line(number)
    const value = leadingColumns(next.text, tabSize)
    if (value === null) continue
    if (value <= indent) break
    end = next.to
  }
  return end > line.to ? { from: line.to, to: end } : null
})

function viewOptions(settings: FileViewSettings, readOnly: boolean): Extension[] {
  return [
    settings.wordWrap ? EditorView.lineWrapping : [],
    EditorState.tabSize.of(settings.tabSize),
    settings.showWhitespace ? highlightWhitespace() : [],
    settings.scrollPastEnd ? scrollPastEnd() : [],
    EditorView.editable.of(!readOnly),
    EditorState.readOnly.of(readOnly)
  ]
}

const THEME = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--bg)',
    color: 'var(--fg)',
    fontSize: 'var(--t-code)'
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: 'var(--t-code-lh)',
    overflow: 'auto'
  },
  '.cm-content': { padding: 'var(--s-4) 0' },
  '.cm-line': { padding: '0 1ch 0 0' },
  '.cm-gutters': {
    backgroundColor: 'var(--bg)',
    color: 'var(--fg3)',
    border: 'none'
  },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '3ch', padding: '0 0 0 calc(2ch + 5px)', fontVariantNumeric: 'tabular-nums' },
  '.cm-foldGutter .cm-gutterElement': { width: '2ch', display: 'flex', justifyContent: 'center', color: 'var(--fg3)', cursor: 'pointer' },
  '.cm-foldPlaceholder': { margin: '0 1ch', padding: '0 var(--s-4)', border: 'none', borderRadius: 'var(--r-xs)', backgroundColor: 'var(--alpha-2)', color: 'var(--fg3)' },
  '.cm-highlightSpace': { backgroundImage: 'radial-gradient(circle at 50% 55%, var(--fg3) 1px, transparent 1.25px)', opacity: '0.6' },
  '.cm-highlightTab': { opacity: '0.6' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, currentColor 8%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--fg) 8%, transparent)', color: 'var(--fg2)' },
  '.cm-cursor': { borderLeftColor: 'var(--fg)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--sel)'
  },
  '.cm-selectionMatch': { backgroundColor: 'var(--sel)' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--sel)',
    outline: '1px solid var(--line2)'
  }
})

export interface CodeEditorProps {
  value: string
  name: string
  readOnly?: boolean
  settings?: FileViewSettings
  onChange: (value: string) => void
  onSave: () => void
  target?: EditorTarget | null
  commentLabels?: LineCommentLabels
  onComment?: (comment: EditorComment) => void
}

export function CodeEditor({ value, name, readOnly, settings = DEFAULT_FILE_VIEW_SETTINGS, onChange, onSave, target, commentLabels, onComment }: CodeEditorProps): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const languageRef = useRef(new Compartment())
  const optionsRef = useRef(new Compartment())
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const readOnlyRef = useRef(readOnly === true)
  readOnlyRef.current = readOnly === true
  const nameRef = useRef(name)
  nameRef.current = name
  const editorText = useRef(value)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  onChangeRef.current = onChange
  onSaveRef.current = onSave
  const [commentHost, setCommentHost] = useState<HTMLElement | null>(null)
  const [comment, setComment] = useState<{ start: number; end: number; body: string } | null>(null)
  const [spanField] = useState(() => commentField(setCommentHost))
  const commentsEnabled = !!onComment && !!commentLabels
  const commentsEnabledRef = useRef(commentsEnabled)
  const onCommentRef = useRef(onComment)
  onCommentRef.current = onComment

  const closeComment = (): void => {
    setComment(null)
    const view = viewRef.current
    view?.dispatch({ effects: setCommentSpan.of(null) })
    view?.focus()
  }
  const saveComment = (): void => {
    const view = viewRef.current
    if (!comment || !view || !onCommentRef.current) return
    const body = comment.body.trim()
    if (!body) return
    const span = view.state.field(spanField, false)
    if (!span) return
    const { doc } = view.state
    const first = doc.lineAt(span.from)
    const last = doc.lineAt(span.to)
    const range = { start: first.number, end: last.number }
    const lines = doc.sliceString(first.from, last.to).split('\n')
    const code = commentQuoteLines(lines, range.start, range).join('\n')
    onCommentRef.current({ ...range, code, text: body })
    closeComment()
  }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    const openComment = (view: EditorView, lineFrom: number): boolean => {
      const doc = view.state.doc
      const clicked = doc.lineAt(lineFrom)
      const main = view.state.selection.main
      let first = clicked
      let last = clicked
      if (!main.empty) {
        const a = doc.lineAt(main.from)
        const b = doc.lineAt(main.to)
        if (clicked.number >= a.number && clicked.number <= b.number) {
          first = a
          last = main.to === b.from && b.number > a.number ? doc.line(b.number - 1) : b
        }
      }
      setComment({ start: first.number, end: last.number, body: '' })
      view.dispatch({ effects: setCommentSpan.of({ from: first.from, to: last.to }) })
      return true
    }
    const commentExtensions: Extension[] = commentsEnabledRef.current
      ? [
          spanField,
          gutter({
            class: 'v3-editor-comment-gutter',
            lineMarker: () => PLUS,
            initialSpacer: () => PLUS,
            domEventHandlers: { mousedown: (view, line, event) => (event.preventDefault(), openComment(view, line.from)) }
          })
        ]
      : []
    const extensions: Extension[] = [
      ...commentExtensions,
      lineNumbers(),
      foldGutter({ openText: '⌄', closedText: '›' }),
      indentFolding,
      highlightActiveLine(),
      highlightActiveLineGutter(),
      history(),
      drawSelection(),
      dropCursor(),
      rectangularSelection(),
      crosshairCursor(),
      indentOnInput(),
      bracketMatching(),
      highlightSelectionMatches(),
      syntaxHighlighting(HIGHLIGHT),
      languageRef.current.of(editorLanguage(nameRef.current)),
      optionsRef.current.of(viewOptions(settingsRef.current, readOnlyRef.current)),
      keymap.of([
        {
          key: 'Mod-s',
          preventDefault: true,
          run: () => {
            onSaveRef.current()
            return true
          }
        },
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
        ...foldKeymap,
        indentWithTab
      ]),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return
        const span = update.state.field(spanField, false)
        if (span) {
          const start = update.state.doc.lineAt(span.from).number
          const end = update.state.doc.lineAt(span.to).number
          setComment((prev) => prev && (prev.start !== start || prev.end !== end) ? { ...prev, start, end } : prev)
        }
        const next = update.transactions[0]?.annotation(externalText) ?? changedText(editorText.current, update)
        editorText.current = next
        onChangeRef.current(next)
      }),
      THEME
    ]
    const view = new EditorView({ state: EditorState.create({ doc: value, extensions }), parent: host })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (editorText.current === value) return
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, annotations: externalText.of(value) })
  }, [value])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({ effects: languageRef.current.reconfigure(editorLanguage(name)) })
  }, [name])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: optionsRef.current.reconfigure(viewOptions(settings, readOnly === true)) })
  }, [settings, readOnly])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !target || !(target.line >= 1)) return
    const doc = view.state.doc
    const first = doc.line(Math.min(target.line, doc.lines))
    const last = doc.line(Math.min(Math.max(target.lineEnd ?? target.line, target.line), doc.lines))
    view.dispatch({ selection: { anchor: first.from, head: last.to }, effects: EditorView.scrollIntoView(first.from, { y: 'center' }) })
  }, [target?.line, target?.lineEnd, target?.nonce])

  useEffect(() => {
    if (readOnly) return
    viewRef.current?.focus()
  }, [readOnly])

  return (
    <>
      <div className="v3-editor" ref={hostRef} data-testid="v3-editor" />
      {comment && commentHost && commentLabels
        ? createPortal(
            <LineCommentCard
              range={{ start: comment.start, end: comment.end }}
              body={comment.body}
              labels={commentLabels}
              onChange={(body) => setComment((prev) => (prev ? { ...prev, body } : prev))}
              onSave={saveComment}
              onCancel={closeComment}
            />,
            commentHost
          )
        : null}
    </>
  )
}
