import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Attachment, FileListingStatus, FileRequestContext, SlashCommand } from '../../../../shared/ipc'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { findAtQuery, replaceAtQuery } from './at-query'
import { swallowsPendingCompletionKey, type ComposerKeyEvent } from './composer-keys'
import { replaceTextRange, type ComposerAtomSpec, type TextSelection } from './composer-text'
import { imageRefLabel, imageRefMatches, imageRefPrefix } from './image-refs'
import { completionRequestKey, createCompletionScopeSelector, sameFileCwd } from './completion-scope'
import { attachSessionQuote } from './use-session-quote'
import { COMPUTER_MENTION } from '../../../../shared/computer-mention'
import {
  filterMentionCandidates,
  matchingKindHints,
  parseMentionQuery,
  type MentionCandidate
} from '../../../../shared/mention-refs'

export interface ImageRefOption {
  n: number
  label: string
  attachment: Attachment
}

export interface SshTargetOption {
  nickname?: string
  alias: string
  computer: string
}
import { findSlashQuery, replaceSlashQuery } from './slash-query'
import { slashGroupRank } from './composer-layout'

export type SlashLoadStatus = 'idle' | 'loading' | 'error'

export interface CompletionState {
  slashQuery: string | null
  slashMatches: SlashCommand[]
  slashStatus: SlashLoadStatus
  retrySlash: () => void
  atQuery: string | null
  atComputer: boolean
  atSsh: SshTargetOption[]
  atImages: ImageRefOption[]
  atKindRefs: MentionCandidate[]
  atMatches: string[]
  atLoading: boolean
  atError: boolean
  atStatus: FileListingStatus
  atTruncated: boolean
  cwd: string
  open: boolean
  index: number
  completeSlash: (command: SlashCommand) => void
  completeAt: (path: string) => void
  completeImage: (option: ImageRefOption) => void
  completeRef: (ref: MentionCandidate) => void
  handleKey: (event: ComposerKeyEvent) => boolean
}

interface Options {
  value: string
  cursor: number | null
  setValue: (value: string) => void
  placeCursor: (cursor: number) => void
  insertAtom?: (range: TextSelection, spec: ComposerAtomSpec, trailing?: string) => boolean
  caretInCode?: () => boolean
  caretAfterMention?: () => boolean
  isComposing?: () => boolean
  composing?: boolean
}

export function firstClause(text?: string): string {
  if (!text) return ''
  const cut = text.search(/[。；;（(]|\.\s/)
  const head = (cut > 0 ? text.slice(0, cut) : text).trim()
  return head.length > 24 ? `${head.slice(0, 23)}…` : head
}

export function useCompletion({
  value,
  cursor,
  setValue,
  placeCursor,
  insertAtom,
  caretInCode,
  caretAfterMention,
  isComposing,
  composing = false
}: Options): CompletionState {
  const typedComposing = composing || (isComposing?.() ?? false)
  const commands = useStore((s) => s.commands)
  const commandUse = useStore((s) => s.commandUse)
  const commandsAt = useStore((s) => s.commandsAt)
  const markCommandUsed = useStore((s) => s.markCommandUsed)
  const reloadCommands = useStore((s) => s.reloadCommands)

  const selectScope = useMemo(createCompletionScopeSelector, [])
  const scope = useStore(selectScope)
  const { activeCwd, activeGeneration, activeProjectId } = scope
  const attachments = useStore((s) => s.attachments)
  const { lang, t } = useI18n()

  const [menu, setMenu] = useState<{ open: boolean; index: number }>({ open: false, index: 0 })
  const [filePaths, setPaths] = useState<string[]>([])
  const [fileLoading, setAtLoading] = useState(false)
  const [atError, setAtError] = useState(false)
  const [atStatus, setAtStatus] = useState<FileListingStatus>('empty')
  const [atTruncated, setAtTruncated] = useState(false)
  const [atDismissed, setAtDismissed] = useState(false)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [slashStatus, setSlashStatus] = useState<SlashLoadStatus>('idle')

  const inCode = caretInCode?.() ?? false
  const afterMention = caretAfterMention?.() ?? false
  const slashRange = useMemo(
    () => findSlashQuery(value, cursor ?? value.length, { inCode }),
    [cursor, inCode, value]
  )
  const atRange = useMemo(() => findAtQuery(value, cursor ?? value.length, { inCode, afterMention }), [afterMention, cursor, inCode, value])
  const frozen = useRef<{ slash: string | null; at: string | null }>({ slash: null, at: null })
  if (!typedComposing) frozen.current = { slash: slashRange?.query ?? null, at: atRange?.query ?? null }
  const slashQuery = typedComposing ? frozen.current.slash : slashRange?.query ?? null
  const atQuery = typedComposing ? frozen.current.at : atRange?.query ?? null
  const parsedMention = useMemo(() => (atQuery !== null && !atRange?.quoted ? parseMentionQuery(atQuery) : null), [atQuery, atRange?.quoted])
  const fileAtQuery = parsedMention?.kind === 'file' ? parsedMention.term : parsedMention?.kind ? null : atQuery
  const request = useMemo(() => parsedMention?.kind && parsedMention.kind !== 'file'
    ? { kind: parsedMention.kind, term: parsedMention.term, scope }
    : null, [parsedMention, scope])
  const [result, setResult] = useState<{ request: NonNullable<typeof request>; refs: MentionCandidate[] }>()
  const typedPending = !!request && result?.request !== request
  const atLoading = request ? typedPending : fileLoading
  const paths = request ? [] : filePaths

  useEffect(() => {
    if (!request) return
    let alive = true
    const { kind, term } = request
    const setTypedRefs = (refs: MentionCandidate[]): void => {
      if (alive) setResult({ request, refs })
    }
    if (kind === 'session') {
      const sessions = useStore.getState().sessions
      const list: MentionCandidate[] = sessions.map((item) => ({
        id: `session:${item.id}`,
        kind: 'session',
        label: item.title || item.id,
        description: item.path,
        insertValue: item.title || item.id,
        target: item.path
      }))
      setTypedRefs(filterMentionCandidates(list, term, 12))
      return
    }
    if (kind === 'memory') {
      void Promise.resolve(window.yan?.projectMemory?.())
        .then((view) => {
          if (!view) return setTypedRefs([])
          if (!alive) return
          const list: MentionCandidate[] = view.items.map((item) => ({
            id: `memory:${item.id}`,
            kind: 'memory',
            label: item.title,
            description: item.text.slice(0, 72),
            insertValue: item.title,
            target: item.text
          }))
          setTypedRefs(filterMentionCandidates(list, term, 12))
        })
        .catch(() => { if (alive) setTypedRefs([]) })
      return () => { alive = false }
    }
    void Promise.resolve(window.yan?.listArtifactLibrary?.())
      .then((res) => {
        if (!alive) return
        if (!res) return setTypedRefs([])
        const list: MentionCandidate[] = res.items.filter((item) => item.artifact.path && !item.artifact.unavailable).map((item) => ({
          id: `artifact:${item.artifact.id}`,
          kind: 'artifact',
          label: item.artifact.filename || item.artifact.id,
          description: item.sessionTitle || item.artifact.kind || item.artifact.mediaType,
          insertValue: item.artifact.filename || item.artifact.id,
          target: item.artifact.path
        }))
        setTypedRefs(filterMentionCandidates(list, term, 12))
      })
      .catch(() => { if (alive) setTypedRefs([]) })
    return () => { alive = false }
  }, [request])

  const atKindRefs = useMemo<MentionCandidate[]>(() => {
    if (atQuery === null || atRange?.quoted) return []
    if (request) return result?.request === request ? result.refs : []
    if (parsedMention?.kind === 'file' || atLoading) return []
    const isEn = lang === 'en-US'
    return matchingKindHints(atQuery).map((hint) => ({
      id: `kind:${hint.kind}`,
      kind: hint.kind,
      label: isEn ? hint.labelEn : hint.labelZh,
      description: isEn ? hint.hintEn : hint.hintZh,
      insertValue: hint.prefix
    }))
  }, [atLoading, atQuery, atRange?.quoted, lang, parsedMention?.kind, request, result])

  const atImages = useMemo<ImageRefOption[]>(() => {
    if (atQuery === null || atRange?.quoted) return []
    const prefix = imageRefPrefix(lang)
    const images = attachments.filter((a) => a.kind !== 'file')
    return imageRefMatches(prefix, images.length, atQuery).map((n) => ({
      n,
      label: imageRefLabel(prefix, n),
      attachment: images[n - 1]
    }))
  }, [atQuery, atRange?.quoted, attachments, lang])

  const atComputer = atQuery !== null && !atRange?.quoted &&
    (COMPUTER_MENTION.startsWith(atQuery) || (atQuery !== '' && 'computer'.startsWith(atQuery.toLowerCase())))

  const [sshTargets, setSshTargets] = useState<SshTargetOption[]>([])
  const atOpen = atQuery !== null
  useEffect(() => {
    if (!atOpen) return
    let live = true
    void Promise.resolve(window.yan?.remote?.sshTargets?.())
      .then((list) => { if (live && Array.isArray(list)) setSshTargets(list) })
      .catch(() => undefined)
    return () => { live = false }
  }, [atOpen])
  const atSsh = useMemo<SshTargetOption[]>(() => {
    if (atQuery === null || atRange?.quoted) return []
    const q = atQuery.toLowerCase()
    return sshTargets.filter((target) => target.alias.toLowerCase().includes(q) || target.computer.toLowerCase().includes(q) || target.nickname?.toLowerCase().includes(q))
  }, [atQuery, atRange?.quoted, sshTargets])

  const slashMatches = useMemo(() => {
    if (slashQuery === null) return []
    const q = slashQuery.toLowerCase()
    return commands
      .filter((c) => !c.hiddenInMenu && c.source !== 'compatibility')
      .filter((c) => c.name.toLowerCase().includes(q) || (c.description ?? '').toLowerCase().includes(q))
      .sort((a, b) => {
        const sa = slashGroupRank(a)
        const sb = slashGroupRank(b)
        if (sa !== sb) return sa - sb
        const ua = commandUse[a.name] ?? 0
        const ub = commandUse[b.name] ?? 0
        if (ua !== ub) return ub - ua
        return a.name.localeCompare(b.name)
      })
  }, [commands, slashQuery, commandUse])

  const loadCommands = useCallback(() => {
    setSlashStatus('loading')
    const before = useStore.getState().commandsAt
    return reloadCommands().then(
      () => {
        const current = useStore.getState()
        setSlashStatus(current.commandsAt > before || current.commands.length > 0 ? 'idle' : 'error')
      },
      () => setSlashStatus('error')
    )
  }, [reloadCommands])

  useEffect(() => {
    if (slashQuery === null) return
    setSlashStatus('idle')
    if (Date.now() - commandsAt < 30_000) return
    void loadCommands()
  }, [slashQuery, commandsAt, loadCommands])

  const retrySlash = useCallback(() => {
    void loadCommands()
  }, [loadCommands])

  useEffect(() => {
    if (fileAtQuery === null) {
      setPaths([])
      setAtLoading(false)
      setAtError(false)
      setAtStatus('empty')
      setAtTruncated(false)
      if (atQuery === null) setAtDismissed(false)
      return
    }
    if (atDismissed) {
      setPaths([])
      setAtLoading(false)
      setAtError(false)
      setAtStatus('empty')
      setAtTruncated(false)
      return
    }
    setPaths([])
    setAtLoading(true)
    setAtError(false)
    setAtStatus('empty')
    setAtTruncated(false)
    let alive = true
    const context: FileRequestContext = {
      cwd: activeCwd,
      generation: activeGeneration,
      ...(activeProjectId ? { projectId: activeProjectId } : {})
    }
    const requestKey = completionRequestKey(scope, fileAtQuery)
    const id = setTimeout(() => {
      void window.yan
        .completePath(fileAtQuery, activeCwd, context)
        .then((result) => {
          const currentKey = completionRequestKey(selectScope(useStore.getState()), fileAtQuery)
          const response = result.request
          const responseMatches = !response || (
            sameFileCwd(response.cwd, context.cwd) &&
            response.projectId === context.projectId &&
            response.generation === context.generation
          )
          if (alive && currentKey === requestKey && responseMatches) {
            setPaths(result.paths)
            setAtLoading(false)
            setAtStatus(result.status)
            setAtTruncated(result.truncated)
            setAtError(result.status !== 'ok' && result.status !== 'empty')
          }
        })
        .catch(() => {
          if (alive) {
            setPaths([])
            setAtLoading(false)
            setAtError(true)
          }
        })
    }, 120)
    return () => {
      alive = false
      clearTimeout(id)
    }
  }, [atDismissed, activeCwd, activeGeneration, activeProjectId, atQuery, fileAtQuery, scope, selectScope])

  const slashReady = slashMatches.length > 0 || slashStatus === 'loading' || slashStatus === 'error'
  useEffect(() => {
    if (typedComposing) return
    if (slashQuery !== null && slashReady && !slashDismissed) {
      setMenu((m) => (m.open ? m : { open: true, index: 0 }))
    } else if (atQuery !== null && slashMatches.length === 0 && !atDismissed && (atComputer || atSsh.length > 0 || atImages.length > 0 || atKindRefs.length > 0 || paths.length > 0 || atLoading || atError || atStatus === 'empty')) {
      setMenu((m) => (m.open ? m : { open: true, index: 0 }))
    } else {
      setMenu((m) => (m.open ? { open: false, index: 0 } : m))
    }
  }, [atComputer, atSsh.length, atDismissed, atError, atImages.length, atKindRefs.length, atLoading, atQuery, atStatus, paths.length, slashDismissed, slashMatches.length, slashQuery, slashReady, typedComposing])

  useEffect(() => {
    if (typedComposing) return
    setMenu((m) => (m.open ? { ...m, index: 0 } : m))
  }, [atQuery, slashQuery, typedComposing])

  useEffect(() => {
    setSlashDismissed(false)
  }, [slashQuery])

  const atStart = atRange?.start ?? null
  useEffect(() => {
    setAtDismissed(false)
  }, [atStart])

  const completeSlash = useCallback(
    (command: SlashCommand) => {
      if (!command.executable) return
      const range = findSlashQuery(value, cursor ?? value.length)
      if (!range) return
      const next = replaceSlashQuery(value, range, command.name)
      const atomRange = { start: range.start - 1, end: range.end }
      const spec: ComposerAtomSpec = {
        kind: 'command',
        raw: `/${command.name}`,
        path: command.name,
        label: command.name
      }
      const trailing = next.cursor > atomRange.start + spec.raw.length ? ' ' : ''
      if (!insertAtom?.(atomRange, spec, trailing)) {
        setValue(next.value)
        placeCursor(next.cursor)
      }
      setMenu({ open: false, index: 0 })
      markCommandUsed(command.name)
    },
    [cursor, insertAtom, markCommandUsed, placeCursor, setValue, value]
  )

  const completeAt = useCallback(
    (path: string) => {
      const range = findAtQuery(value, cursor ?? value.length)
      if (!range) return
      const keepOpen = path.endsWith('/') || path.endsWith(':')
      const next = replaceAtQuery(value, range, path)
      if (path.endsWith(':')) {
        setValue(next.value)
        placeCursor(next.cursor)
        setAtDismissed(false)
        setMenu({ open: true, index: 0 })
        return
      }
      const raw = `@${next.value.slice(range.start, next.cursor)}`
      const nickname = atSsh.find(target => target.alias === path)?.nickname
      const spec: ComposerAtomSpec = { kind: 'mention', raw, path, ...(nickname ? { label: nickname } : {}) }
      const trailing = keepOpen || /^\s/.test(value.slice(range.end)) ? '' : ' '
      if (!insertAtom?.({ start: range.start - 1, end: range.end }, spec, trailing)) {
        setValue(next.value)
        placeCursor(next.cursor)
      }
      if (!keepOpen) {
        setAtDismissed(true)
        setMenu({ open: false, index: 0 })
      } else {
        setAtDismissed(false)
      }
    },
    [atSsh, cursor, insertAtom, placeCursor, setValue, value]
  )

  const completeImage = useCallback(
    (option: ImageRefOption) => {
      const range = findAtQuery(value, cursor ?? value.length)
      if (!range) return
      const after = value.slice(range.end)
      const insert = after.startsWith(' ') ? option.label : `${option.label} `
      const next = replaceTextRange(value, { start: range.start, end: range.end }, insert)
      const spec: ComposerAtomSpec = {
        kind: 'image',
        raw: `@${option.label}`,
        path: option.label,
        label: option.label
      }
      const trailing = insert.startsWith(option.label) ? insert.slice(option.label.length) : ''
      if (!insertAtom?.({ start: range.start - 1, end: range.end }, spec, trailing)) {
        setValue(next.text)
        placeCursor(next.cursor)
      }
      setAtDismissed(true)
      setMenu({ open: false, index: 0 })
    },
    [cursor, insertAtom, placeCursor, setValue, value]
  )

  const completeRef = useCallback(
    (ref: MentionCandidate) => {
      if (!ref.target) {
        completeAt(ref.insertValue)
        return
      }
      const range = findAtQuery(value, cursor ?? value.length)
      if (!range) return
      const next = replaceTextRange(value, { start: range.start - 1, end: range.end }, ref.kind === 'memory' ? ref.target : '')
      setValue(next.text)
      placeCursor(next.cursor)
      setAtDismissed(true)
      setMenu({ open: false, index: 0 })
      if (ref.kind === 'session') void attachSessionQuote({ path: ref.target, title: ref.label }, t)
      else if (ref.kind === 'artifact') void useStore.getState().addFileRefPaths([ref.target])
    },
    [completeAt, cursor, placeCursor, setValue, t, value]
  )
  const computerRows = atComputer ? 1 : 0
  const extra = computerRows + atSsh.length
  const kindOffset = extra + atImages.length
  const count = slashMatches.length > 0 ? slashMatches.length : kindOffset + atKindRefs.length + paths.length
  const index = Math.max(0, Math.min(menu.index, count - 1))

  const handleKey = (event: ComposerKeyEvent): boolean => {
    if (typedPending && !atDismissed && swallowsPendingCompletionKey(event.key)) {
      event.preventDefault()
      return true
    }
    if (!menu.open) return false
    if (event.key === 'Escape') {
      event.preventDefault()
      if (slashMatches.length > 0 || slashQuery !== null) setSlashDismissed(true)
      else setAtDismissed(true)
      setMenu({ open: false, index: 0 })
      return true
    }
    if (count === 0) {
      if ((atLoading || slashQuery !== null) && swallowsPendingCompletionKey(event.key)) {
        event.preventDefault()
        return true
      }
      return false
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setMenu((m) => ({ ...m, index: (m.index + 1) % count }))
      return true
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setMenu((m) => ({ ...m, index: (m.index - 1 + count) % count }))
      return true
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setMenu((m) => ({ ...m, index: event.key === 'Home' ? 0 : count - 1 }))
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      if (slashMatches.length > 0) completeSlash(slashMatches[index] ?? slashMatches[0])
      else if (index < computerRows) completeAt(COMPUTER_MENTION)
      else if (index < extra) completeAt(atSsh[index - computerRows].alias)
      else if (index < kindOffset) completeImage(atImages[index - extra])
      else if (index < kindOffset + paths.length) completeAt(paths[index - kindOffset])
      else {
        const ref = atKindRefs[index - kindOffset - paths.length]
        if (ref) completeRef(ref)
        else if (paths[0]) completeAt(paths[0])
      }
      return true
    }
    return false
  }

  return {
    slashQuery,
    slashMatches,
    slashStatus,
    retrySlash,
    atQuery,
    atComputer,
    atSsh,
    atImages,
    atKindRefs,
    atMatches: paths,
    atLoading,
    atError,
    atStatus,
    atTruncated,
    cwd: activeCwd,
    open: menu.open,
    index,
    completeSlash,
    completeAt,
    completeImage,
    completeRef,
    handleKey
  }
}
