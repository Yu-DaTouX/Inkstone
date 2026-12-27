import { formatBytes } from '../diff/limits'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Copy, Download, File as FileIcon, FileArchive, FileText, Folder, FolderOpen, ImageOff, ExternalLink, LayoutGrid, ListTree, RefreshCw, X } from '../../ui/icons'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { Badge, Button, CloseButton, EmptyState, IconButton, ListRow, Notice, PaneHeader, SegmentedControl, Skeleton, Spinner, StatusDot } from '../../ui'
import { CondensingHeader, useCondensingHeader } from '../../ui/Motion'
import type { OfficeDocumentView } from '../../../../shared/office'
import type { AssistantArtifact, FilePreview } from '../../../../shared/ipc'
import { managedArtifactName, ownerOwnsSession, ownerScopedRead, previewKindOf } from '../artifacts/model'
import { CodeEditor } from '../editor/LazyCodeEditor'
import { preloadPdfView } from './LazyPdfView'
import { Markdown } from '../session/Markdown'
import { RemoteImageGroupScope, useRemoteImageGroup, useRemoteImageGroupSummary, type RemoteImageGroup } from '../session/RemoteImage'
import { PaneTitle, PaneTools, usePaneChrome, usePaneMenu, usePaneSubTabs, type PaneMenuItem } from '../workbench/pane-chrome'
import { editorIsEditableKind } from '../editor/editable-kind'
import { showPreview, takeAttachedPreviewState, usePreviewBindings, usePreviewTabs } from '../workbench/preview-bindings'
import type { PreviewPaneProps } from '../workbench/types'
import { previewText, type PreviewText } from './preview-text'
import { filesText } from '../files/files-text'
import { FileBreadcrumbs } from '../files/FileBreadcrumbs'
import { breadcrumbParent } from '../files/breadcrumb-model'
import { rootLabel, toAbsolutePath, toRelativePath } from '../files/files-model'
import { usePreviewFreshness } from './use-preview-freshness'
import { prefersRenderedHtml, useLiveHtml } from './live-html'
import { createPreviewManifestSelector, livePreviewTarget, samePreviewPath } from './preview-stream'
import { CodeView, type CodeComment, type CodeViewTarget, type CodeViewText } from './CodeView'
import { PreviewTabs } from './PreviewTabs'
import { DocOutline } from './DocOutline'
import { useFileViewSettings } from './use-file-view-settings'
import { FILE_TAB_SIZES, type FileViewSettings } from './file-view-settings'
import { previewBodyKind, previewNotes, previewProblem, type PreviewNote, type PreviewProblem } from './preview-issue'
import {
  csvDelimiterOf,
  previewFormatIsFont,
  previewFormatOf,
  previewFormatUsesText,
  type PreviewFormat
} from './preview-format'
import { CsvTableView } from './CsvTableView'
import { OfficeView } from './OfficeView'
import { NotebookView } from './NotebookView'
import { FontPreview } from './FontPreview'
import { HtmlPreviewFrame, type PreviewFocus } from './HtmlPreviewFrame'
import { HtmlCanvas } from './HtmlCanvas'
import { MediaView } from './MediaView'
import { SvgView } from './SvgView'
import { previewDraftStore } from './preview-draft-store'
import {
  draftIsDirty,
  draftSaveFailure,
  dropCleanDrafts,
  dropDraft,
  loadedDraft,
  patchDraft,
  putDraft,
  type DraftSaveFailure
} from './preview-drafts'
import { serializeLineComment } from './code-line-comment'
import { movePreviewTab, previewTabDetail, previewTabLabel } from '../workbench/preview-state'
import {
  dropPreviewSelection,
  previewBaseName,
  previewScopeKey,
  previewViewKey,
  sameViewTarget,
  recordPreviewSelection,
  resolvePreviewPath,
  type PreviewSelectionEntry
} from './preview-selection'
import './preview.css'

function saveFailureText(failure: DraftSaveFailure | undefined, text: PreviewText): string {
  if (failure?.kind === 'denied') return text.saveDenied
  if (failure?.kind === 'permission') return text.savePermission
  return failure?.detail ? text.saveFailedDetail(failure.detail) : text.saveFailed
}

function parentDir(abs: string): string {
  const at = Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\'))
  return at > 0 ? abs.slice(0, at) : abs
}

type PreviewView =
  | { kind: 'empty' }
  | { kind: 'loading'; name: string }
  | {
      kind: 'text'
      format: PreviewFormat | null
      name: string
      abs: string
      text: string
      truncated: boolean
      windowStart?: number
      windowEnd?: number
      notes: PreviewNote[]
    }
  | { kind: 'media'; format: 'image' | 'audio' | 'video' | 'pdf'; name: string; abs: string; notes: PreviewNote[] }
  | { kind: 'office'; name: string; abs: string; view: OfficeDocumentView }
  | { kind: 'notebook'; name: string; abs: string; text: string; notes: PreviewNote[] }
  | { kind: 'font'; name: string; abs: string; notes: PreviewNote[] }
  | { kind: 'binary'; name: string; abs: string; bytes: number; media: boolean; notes: PreviewNote[] }
  | { kind: 'problem'; name: string; problem: PreviewProblem }
  | { kind: 'error'; name: string; message: string }

export function PreviewPane({ owner, visible = true, path, onRevealInTree, standalone = false }: PreviewPaneProps): ReactElement {
  const { lang } = useI18n()
  const text = previewText(lang)
  const [viewSlot, setViewSlot] = useState<{ key: string; view: PreviewView } | null>(null)
  const [diskStat, setDiskStat] = useState<{ key: string; abs: string; mtimeMs?: number; size?: number } | null>(null)
  const [reload, setReload] = useState(0)
  const [selections, setSelections] = useState<ReadonlyMap<string, PreviewSelectionEntry>>(() => new Map())
  const previewTabs = usePreviewTabs(owner.key)
  const [sourceChoice, setSourceChoice] = useState<boolean | null>(null)
  const [editBlocked, setEditBlocked] = useState<ReadonlySet<string>>(() => new Set())
  const [viewSettings, setViewSetting] = useFileViewSettings()
  const chrome = usePaneChrome()
  const remoteImages = useRemoteImageGroup()

  const scopeKey = previewScopeKey(owner)
  const { getSnapshot, subscribe, update: setDrafts } = useMemo(() => previewDraftStore(scopeKey), [scopeKey])
  const drafts = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const externalPath = path ?? null
  const resolved = resolvePreviewPath(selections.get(scopeKey), externalPath)
  if (resolved.externalChanged) {
    setSelections((prev) => dropPreviewSelection(prev, scopeKey))
  }
  const activePath = resolved.path
  const attachedPreview = usePreviewBindings((state) => {
    const request = state.attachedPreview
    return request && request.ownerKey === owner.key && activePath && samePreviewPath(request.artifact.path, activePath) ? request : null
  })
  const attachedNonce = attachedPreview?.nonce
  const restoreAttachedState = useCallback((hash: string) =>
    attachedNonce === undefined ? null : takeAttachedPreviewState(attachedNonce, hash), [attachedNonce])
  const viewKey = previewViewKey(scopeKey, activePath, reload)
  const ownerKeyRef = useRef(owner.key)
  ownerKeyRef.current = owner.key

  const ownsCurrent = useStore((store) => ownerOwnsSession(owner, store.session?.sessionId ?? null))
  const liveTarget = useLiveHtml((state) => visible && ownsCurrent ? livePreviewTarget(state.target, owner.sessionId, activePath) : null)
  const liveMatch = liveTarget !== null
  const liveGenerating = liveTarget?.generating ?? false
  const liveRevision = liveTarget?.revision ?? 0
  useEffect(() => {
    if (liveRevision > 0) setReload((value) => value + 1)
  }, [liveRevision])

  useEffect(() => {
    if (!visible) return undefined
    if (!activePath || !viewKey) {
      setViewSlot(null)
      return undefined
    }
    const expectedKey = owner.key
    const expectedViewKey = viewKey
    const cwd = owner.cwd
    const name = previewBaseName(activePath)
    let cancelled = false
    if (activePath.toLowerCase().endsWith('.pdf')) void preloadPdfView()
    const run = async (): Promise<void> => {
      const scoped = await ownerScopedRead<FilePreview>({
        expectedKey,
        currentKey: () => ownerKeyRef.current,
        read: () => window.yan.readPreview(activePath, undefined, cwd)
      })
      if (cancelled) return
      if (!scoped.ok) {
        setViewSlot({ key: expectedViewKey, view: { kind: 'error', name, message: text.failed } })
        return
      }
      const result = scoped.value
      const problem = previewProblem(result)
      if (problem) {
        setViewSlot({ key: expectedViewKey, view: { kind: 'problem', name: result.name || name, problem } })
        return
      }
      const notes = managedArtifactName(result.abs || activePath) ? previewNotes(result).filter((note) => note !== 'outside') : previewNotes(result)
      const body = previewBodyKind(result)
      const format = previewFormatOf(result.name)
      if (!cancelled) {
        setDiskStat({ key: expectedViewKey, abs: result.abs, mtimeMs: result.mtimeMs, size: result.size })
      }
      if ((format === 'image' || format === 'audio' || format === 'video' || format === 'pdf') && result.abs) {
        setViewSlot({ key: expectedViewKey, view: { kind: 'media', format, name: result.name, abs: result.abs, notes } })
        return
      }
      if (format === 'notebook' && result.abs) {
        const source = await window.yan.readPreviewBytes(result.abs, cwd)
        if (cancelled) return
        if (!source.ok || !source.bytes) {
          setViewSlot({ key: expectedViewKey, view: { kind: 'error', name: result.name, message: source.error || text.failed } })
          return
        }
        setViewSlot({
          key: expectedViewKey,
          view: { kind: 'notebook', name: result.name, abs: result.abs, text: new TextDecoder('utf-8').decode(source.bytes), notes }
        })
        return
      }
      if (previewFormatIsFont(format) && result.abs) {
        setViewSlot({ key: expectedViewKey, view: { kind: 'font', name: result.name, abs: result.abs, notes } })
        return
      }
      const capability = previewKindOf(result.name)
      if (capability === 'office') {
        const officeView = await window.yan.office.preview(result.abs, cwd)
        if (!cancelled) {
          setViewSlot({ key: expectedViewKey, view: { kind: 'office', name: result.name, abs: result.abs, view: officeView } })
        }
        return
      }
      if (format === 'svg' && result.abs) {
        const source = await window.yan.readEditableFile(result.abs, cwd)
        if (cancelled) return
        if (source.ok) {
          setViewSlot({
            key: expectedViewKey,
            view: {
              kind: 'text',
              format,
              name: result.name,
              abs: result.abs,
              text: source.text,
              truncated: result.truncated === true,
              windowStart: result.windowStart,
              windowEnd: result.windowEnd,
              notes
            }
          })
          return
        }
        setViewSlot({ key: expectedViewKey, view: { kind: 'media', format: 'image', name: result.name, abs: result.abs, notes } })
        return
      }
      if (body === 'image' && result.abs) {
        setViewSlot({ key: expectedViewKey, view: { kind: 'media', format: 'image', name: result.name, abs: result.abs, notes } })
        return
      }
      if (body === 'text' && typeof result.text === 'string') {
        setViewSlot({
          key: expectedViewKey,
          view: {
            kind: 'text',
            format,
            name: result.name,
            abs: result.abs,
            text: result.text,
            truncated: result.truncated === true,
            windowStart: result.windowStart,
            windowEnd: result.windowEnd,
            notes
          }
        })
        return
      }
      setViewSlot({ key: expectedViewKey, view: { kind: 'binary', name: result.name, abs: result.abs, bytes: result.size, media: body === 'media', notes } })
    }
    void run().catch((error: unknown) => {
      if (cancelled) return
      setViewSlot({
        key: expectedViewKey,
        view: { kind: 'error', name, message: error instanceof Error && error.message ? error.message : text.failed }
      })
    })
    return () => {
      cancelled = true
    }
  }, [visible, viewKey, activePath, owner.key, owner.cwd, text.failed])

  const view: PreviewView =
    viewKey && viewSlot && viewSlot.key === viewKey
      ? viewSlot.view
      : viewKey && viewSlot && sameViewTarget(viewSlot.key, viewKey) && viewSlot.view.kind !== 'loading'
        ? viewSlot.view
        : activePath
        ? { kind: 'loading', name: previewBaseName(activePath) }
        : { kind: 'empty' }
  const activeAbs = 'abs' in view ? view.abs : view.kind === 'problem' ? activePath ?? '' : ''
  const reloadLabel = view.kind === 'problem' || view.kind === 'error' ? text.retry : text.reload
  const artifactName = managedArtifactName(activeAbs || activePath || '')
  const name = attachedPreview ? `${attachedPreview.artifact.filename} · v${attachedPreview.artifact.version ?? 1}` : artifactName ?? ('name' in view ? view.name : '')
  const draft = activeAbs && !attachedPreview ? drafts.get(activeAbs) ?? null : null
  const editable = !attachedPreview && view.kind === 'text' && editorIsEditableKind(name)
  const dirty = draftIsDirty(draft)
  const textPreview = view.kind === 'text' && previewFormatUsesText(view.format)
  const tabTarget = previewTabs?.target
  const codeTarget: CodeViewTarget | null =
    tabTarget && activePath && samePreviewPath(tabTarget.path, activePath) ? { line: tabTarget.line, lineEnd: tabTarget.lineEnd, nonce: tabTarget.nonce } : null
  const liveRender = (liveMatch || prefersRenderedHtml(activeAbs || activePath)) && view.kind === 'text' && view.format === 'html'
  const sourceMode = dirty || (sourceChoice ?? (!attachedPreview && !liveRender && !!codeTarget))
  const renderedFormat = view.kind === 'text' && (view.format === 'markdown' || view.format === 'csv' || view.format === 'html' || view.format === 'svg')
  const rawMode = textPreview && (!renderedFormat || sourceMode)
  const recoveryProblem = dirty && view.kind === 'problem' ? view.problem : null
  const editing = !!draft && (rawMode || !!recoveryProblem)
  const reading = textPreview && !sourceMode && !editing
  const wantEditor = editable && rawMode && view.kind === 'text' && !view.truncated && !editBlocked.has(activeAbs)
  const [canvasChoice, setCanvasChoice] = useState<boolean | null>(readCanvasChoice)
  const fileHtml = view.kind === 'text' && view.format === 'html'
  const liveDraft =
    liveMatch && liveTarget?.draft != null && (liveTarget.drafting || !fileHtml) && !editing && sourceChoice !== true ? liveTarget.draft : null
  const htmlReading = (reading && fileHtml) || liveDraft !== null
  const canvas = !attachedPreview && htmlReading && (canvasChoice ?? (liveMatch || prefersRenderedHtml(activeAbs || activePath)))
  const chooseCanvas = (next: boolean): void => {
    setCanvasChoice(next)
    writeCanvasChoice(next)
  }

  const freshnessTarget =
    viewKey && diskStat && diskStat.key === viewKey
      ? { abs: diskStat.abs, cwd: owner.cwd, mtimeMs: diskStat.mtimeMs, size: diskStat.size }
      : null
  usePreviewFreshness(visible && ownsCurrent, freshnessTarget, () => setReload((value) => value + 1), liveGenerating ? 1000 : undefined)
  useEffect(() => setSourceChoice(null), [activePath, attachedNonce])

  const openArtifact = useCallback(
    (artifactPath: string): void => {
      setSelections((prev) => recordPreviewSelection(prev, scopeKey, artifactPath, externalPath))
      showPreview(owner.key, artifactPath, { preview: true })
    },
    [scopeKey, externalPath, owner.key]
  )

  const reveal = useCallback((): void => {
    if (activeAbs) void window.yan.revealPath(activeAbs)
  }, [activeAbs])
  const open = useCallback((): void => {
    if (activeAbs) void window.yan.openPath(activeAbs)
  }, [activeAbs])
  const copy = useCallback((): void => {
    if (activeAbs) void navigator.clipboard.writeText(activeAbs)
  }, [activeAbs])
  const [exportError, setExportError] = useState<string | null>(null)
  const exportPng = useCallback((): void => {
    if (!activeAbs) return
    setExportError(null)
    void window.yan.exportHtmlImage(activeAbs).then(
      (result) => { if (!result.ok) setExportError(result.error ?? '') },
      (error: unknown) => setExportError(error instanceof Error ? error.message : String(error))
    )
  }, [activeAbs])

  const crumbs = useMemo(() => {
    if (!activeAbs || artifactName) return []
    const rel = toRelativePath(owner.cwd, activeAbs)
    if (!rel) return []
    return rel.split('/').filter(Boolean)
  }, [activeAbs, artifactName, owner.cwd])

  useEffect(() => {
    if (!wantEditor || !activeAbs) return undefined
    const abs = activeAbs
    let live = true
    void window.yan.readEditableFile(abs, owner.cwd).then(
      (result) => {
        if (!live) return
        if (!result.ok) {
          setEditBlocked((prev) => new Set(prev).add(abs))
          return
        }
        setDrafts((prev) => {
          const current = prev.get(abs)
          if (!current) return putDraft(prev, loadedDraft(abs, result.text, result.hash))
          return !draftIsDirty(current) && !current.saving && current.hash !== result.hash ? putDraft(prev, loadedDraft(abs, result.text, result.hash)) : prev
        })
      },
      () => {
        if (live) setEditBlocked((prev) => new Set(prev).add(abs))
      }
    )
    return () => {
      live = false
    }
  }, [wantEditor, activeAbs, owner.cwd, reload, drafts.has(activeAbs), setDrafts])

  const saveDraft = useCallback(async (): Promise<void> => {
    if (!draft || draft.saving || getSnapshot().get(draft.abs) !== draft) return
    const current = draft
    const abs = current.abs
    setDrafts((prev) => patchDraft(prev, abs, (value) => ({ ...value, saving: true })))
    try {
      const result = await window.yan.writeEditableFile(abs, current.text, current.hash, owner.cwd)
      setDrafts((prev) =>
        patchDraft(prev, abs, (value) => {
          if (result.status === 'saved') {
            return { ...value, original: current.text, hash: result.hash ?? value.hash, saving: false, conflict: false, failed: false }
          }
          return result.status === 'conflict'
            ? { ...value, saving: false, conflict: true, failed: false, failure: undefined }
            : { ...value, saving: false, conflict: false, failed: true, failure: draftSaveFailure(result.status, result.error) }
        })
      )
      if (result.status === 'saved') setReload((value) => value + 1)
    } catch (error) {
      setDrafts((prev) => patchDraft(prev, abs, (value) => ({ ...value, saving: false, failed: true, failure: draftSaveFailure('failed', error instanceof Error ? error.message : String(error)) })))
    }
  }, [draft, owner.cwd, getSnapshot, setDrafts])

  const reloadDraft = useCallback(async (): Promise<void> => {
    if (!draft) return
    const abs = draft.abs
    try {
      const result = await window.yan.readEditableFile(abs, owner.cwd)
      if (!result.ok) {
        setDrafts((prev) => patchDraft(prev, abs, (value) => ({ ...value, conflict: false, failed: true })))
        return
      }
      setDrafts((prev) => (prev.get(abs) === draft ? putDraft(prev, loadedDraft(abs, result.text, result.hash)) : prev))
    } catch {
      setDrafts((prev) => patchDraft(prev, abs, (value) => ({ ...value, conflict: false, failed: true })))
    }
  }, [draft, owner.cwd, setDrafts])

  const selectTab = useCallback(
    (tab: string): void => {
      usePreviewBindings.getState().select(owner.key, tab)
    },
    [owner.key]
  )

  const closeTab = useCallback(
    (tab: string): void => {
      usePreviewBindings.getState().close(owner.key, tab)
    },
    [owner.key]
  )

  const closeAllTabs = useCallback((): void => {
    usePreviewBindings.getState().closeAll(owner.key)
  }, [owner.key])

  const reorderTab = useCallback(
    (tab: string, toIndex: number): void => {
      const store = usePreviewBindings.getState()
      usePreviewBindings.setState({ bindings: movePreviewTab(store.bindings, owner.key, tab, toIndex) })
    },
    [owner.key]
  )

  const addComment = useCallback(
    (comment: CodeComment): void => {
      if (!activeAbs) return
      const serialized = serializeLineComment({
        path: previewTabDetail(activeAbs, owner.cwd),
        start: comment.start,
        end: comment.end,
        code: comment.code,
        text: comment.text,
        lang
      })
      if (serialized) useStore.getState().insertIntoComposer(serialized)
    },
    [activeAbs, owner.cwd, lang]
  )

  const commentLabels = useMemo(
    () => ({
      commentOnLine: text.commentOnLine,
      commentOnLines: text.commentOnLines,
      commentPlaceholder: text.commentPlaceholder,
      commentHint: text.commentHint,
      commentSave: text.commentSave,
      commentCancel: text.commentCancel,
      commentCancelText: text.commentCancelText
    }),
    [text]
  )

  const tabList = previewTabs && previewTabs.tabs.length > 0 ? previewTabs.tabs : activePath ? [activePath] : []
  const activeTab = previewTabs?.active ?? activePath ?? ''
  const tabListKey = tabList.join('\n')
  useEffect(() => {
    const tabs = tabListKey ? tabListKey.split('\n') : []
    setDrafts((prev) => dropCleanDrafts(prev, (abs) => abs === activeAbs || tabs.some((tab) => samePreviewPath(tab, abs))))
  }, [drafts, tabListKey, activeAbs, setDrafts])
  const bindings = usePreviewBindings.getState
  const tabStrip = tabList.length && !standalone ? (
    <PreviewTabs
      tabs={tabList}
      active={activeTab}
      preview={previewTabs?.preview ?? null}
      cwd={owner.cwd}
      chrome={!!chrome}
      text={text}
      onSelect={selectTab}
      onClose={closeTab}
      onKeep={(tab) => bindings().keep(owner.key, tab)}
      onCloseOthers={(tab) => bindings().closeOthers(owner.key, tab)}
      onCloseRight={(tab) => bindings().closeRight(owner.key, tab)}
      onCloseAll={closeAllTabs}
      onReorder={reorderTab}
      onRevealInTree={onRevealInTree}
    />
  ) : null

  // 在右栏里，打开的文件直接是右栏标签，这里不再画第二排
  const pages = chrome && !standalone && previewTabs?.tabs.length ? previewTabs.tabs : null
  usePaneSubTabs(
    pages
      ? {
          items: pages.map((tab) => ({ id: tab, label: previewTabLabel(tab), detail: previewTabDetail(tab, owner.cwd), kind: 'file' as const })),
          active: activeTab || null,
          actions: {
            select: selectTab,
            close: closeTab,
            closeOthers: (tab) => bindings().closeOthers(owner.key, tab)
          }
        }
      : null
  )

  const toolButtons = (
    <>
      {renderedFormat ? (
        <SegmentedControl
          label={text.displayMode}
          value={rawMode ? 'raw' : 'preview'}
          onChange={(next) => setSourceChoice(next === 'raw')}
          options={[
            { value: 'preview', label: text.previewTab, title: editing && dirty ? text.saveFirst : undefined, testId: 'v3-preview-mode-preview', disabled: editing && dirty },
            { value: 'raw', label: text.rawTab, testId: 'v3-preview-mode-raw' }
          ]}
        />
      ) : null}
      {htmlReading && !attachedPreview ? (
        <IconButton
          size="sm"
          aria-label={canvas ? text.singleMode : text.canvasMode}
          aria-pressed={canvas}
          data-testid="v3-preview-canvas-toggle"
          onPress={() => chooseCanvas(!canvas)}
        >
          <LayoutGrid size={14} />
        </IconButton>
      ) : null}
    </>
  )

  usePaneMenu(
    'preview',
    activeAbs
      ? [
          { id: 'preview:open', label: text.open, icon: <ExternalLink size={14} aria-hidden />, onAction: open },
          { id: 'preview:reveal', label: text.reveal, icon: <FolderOpen size={14} aria-hidden />, onAction: reveal },
          { id: 'preview:copy', label: text.copyPath, icon: <Copy size={14} aria-hidden />, onAction: copy },
          ...(fileHtml ? [{ id: 'preview:exportPng', label: text.exportPng, icon: <Download size={14} aria-hidden />, onAction: exportPng }] : []),
          ...(onRevealInTree && crumbs.length
            ? [{ id: 'preview:revealInTree', label: text.revealInTree, icon: <ListTree size={14} aria-hidden />, onAction: () => onRevealInTree(activeAbs) }]
            : []),
          { id: 'preview:reload', label: reloadLabel, icon: <RefreshCw size={14} aria-hidden />, onAction: () => setReload((value) => value + 1) },
          ...(tabList.length > 1
            ? [{ id: 'preview:closeAll', label: text.closeAllTabs, icon: <X size={14} aria-hidden />, onAction: closeAllTabs }]
            : tabList.length === 1 && chrome
              ? [{ id: 'preview:close', label: `${text.closeTab}: ${name}`, icon: <X size={14} aria-hidden />, onAction: () => closeTab(tabList[0]) }]
              : [])
        ]
      : []
  )

  usePaneMenu(
    'preview-view',
    activeAbs ? [{ id: 'preview-view', label: text.viewOptions, items: viewSettingsMenu(viewSettings, setViewSetting, text), onAction: () => undefined }] : []
  )

  const condense = useCondensingHeader(activeAbs || activePath || '', { accept: acceptsCondenseScroll })
  const mergedHead = !!chrome && !!tabStrip
  const remoteNoticeInBar = !!chrome && !!activeAbs
  const barNotice = remoteNoticeInBar ? <RemoteImagesNotice group={remoteImages} text={text} inBar /> : null
  const singleTab = mergedHead && (tabList.length === 1 || !!pages)
  const crumbPath = useMemo(() => {
    if (!activeAbs || !crumbs.length) return null
    return breadcrumbParent(crumbs.join('/')) ?? ''
  }, [activeAbs, crumbs])

  const crumbNav =
    crumbPath !== null ? (
      <FileBreadcrumbs
        rootLabel={rootLabel(owner.cwd)}
        path={crumbPath}
        text={filesText(lang)}
        label={text.crumbsLabel}
        tail={mergedHead && !singleTab ? undefined : name}
        className="v3-preview-breadcrumbs"
        siblings={{
          cwd: owner.cwd,
          generation: owner.generation ?? 0,
          onOpenFile: (rel) => showPreview(owner.key, toAbsolutePath(owner.cwd, rel), { preview: false })
        }}
      />
    ) : null
  const chromePathLabel = ((): { dir: string; name: string } => {
    if (crumbs.length > 1) return { dir: crumbs.slice(0, -1).join('/'), name }
    if (!activeAbs || artifactName) return { dir: '', name }
    const rel = toRelativePath(owner.cwd, activeAbs) ?? activeAbs
    const dir = rel.replace(/[\\/][^\\/]*$/, '')
    if (dir !== rel) return { dir, name }
    const root = owner.cwd ? (owner.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '') : ''
    return { dir: root, name }
  })()
  const chromePathRow =
    mergedHead || !chrome || !activeAbs ? null : (
      <div className="v3-preview-pathbar" data-testid="v3-preview-pathbar">
        {crumbNav ? (
          <CondensingHeader
            state={condense}
            className="v3-preview-pathfold"
            compact={
              <span className="v3-preview-pathname" data-compact title={activeAbs}>
                {name}
              </span>
            }
          >
            {crumbNav}
          </CondensingHeader>
        ) : (
          <CondensingHeader
            state={condense}
            className="v3-preview-pathfold"
            compact={
              <span className="v3-preview-pathname" data-compact title={activeAbs}>
                {name}
              </span>
            }
          >
            <span className="v3-preview-pathstack" title={activeAbs}>
              {chromePathLabel.dir ? (
                <>
                  <span className="v3-preview-pathdir">{chromePathLabel.dir}</span>
                  <span className="v3-files-crumb-sep" aria-hidden>
                    ›
                  </span>
                </>
              ) : null}
              <span className="v3-preview-pathname">{chromePathLabel.name}</span>
            </span>
          </CondensingHeader>
        )}
        {barNotice}
        <span className="v3-preview-pathtools">{toolButtons}</span>
      </div>
    )
  const pathRow = mergedHead || chrome ? null : crumbNav ? (
    <CondensingHeader state={condense} compact={null}>
      {crumbNav}
    </CondensingHeader>
  ) : null

  return (
    <section className="v3-preview" data-testid="v3-preview" aria-label={text.title} onScrollCapture={pathRow || chromePathRow ? condense.onScrollCapture : undefined}>
      {chrome ? (
        mergedHead ? (
          <>
            <PaneTitle>
              <span className="v3-preview-headrow" data-testid="v3-preview-headrow" data-single={singleTab ? '' : undefined}>
                {singleTab ? null : tabStrip}
                {activeAbs ? (crumbNav ?? (singleTab ? <span className="v3-preview-pathname" title={activeAbs}>{name}</span> : null)) : null}
              </span>
            </PaneTitle>
            {activeAbs ? (
              <PaneTools>
                {barNotice}
                {toolButtons}
              </PaneTools>
            ) : null}
          </>
        ) : (
          <PaneTitle>{chromePathRow}</PaneTitle>
        )
      ) : (
        <>
          {previewTabs && previewTabs.tabs.length > 1 ? (
            <div className="v3-preview-tabs">
              {tabStrip}
              <CloseButton size="sm" aria-label={text.closeAllTabs} onPress={closeAllTabs} />
            </div>
          ) : null}
          <PaneHeader
            size="sm"
            title={<span title={activeAbs}>{name || text.title}</span>}
            actions={
              <>
                {activeAbs ? (
                  <>
                    <IconButton size="sm" aria-label={text.open} onPress={open}>
                      <ExternalLink size={14} />
                    </IconButton>
                    <IconButton size="sm" aria-label={text.reveal} onPress={reveal}>
                      <FolderOpen size={14} />
                    </IconButton>
                    <IconButton size="sm" aria-label={text.copyPath} onPress={copy}>
                      <Copy size={14} />
                    </IconButton>
                    {toolButtons}
                  </>
                ) : null}
                <IconButton size="sm" aria-label={reloadLabel} onPress={() => setReload((value) => value + 1)}>
                  <RefreshCw size={14} />
                </IconButton>
              </>
            }
          />
        </>
      )}
      {editing && draft && (dirty || draft.saving || draft.conflict || draft.failed) ? (
        <div className="v3-preview-editbar" data-testid="v3-preview-editbar">
          <span className="v3-preview-editstate" data-testid="v3-preview-editstate" data-tone={!draft.saving && (draft.conflict || draft.failed) ? 'fail' : undefined} title={!draft.saving && !draft.conflict && draft.failed ? draft.failure?.detail : undefined}>
            {draft.conflict || draft.failed ? <StatusDot kind="fail" /> : dirty && !draft.saving ? <StatusDot kind="awaiting" /> : null}
            <span className="v3-preview-editstate-text">
              {recoveryProblem ? `${problemTitle(recoveryProblem, text)} · ${text.dirty}` : draft.saving
                ? text.saving
                : draft.conflict
                  ? text.conflict
                  : draft.failed
                    ? saveFailureText(draft.failure, text)
                    : dirty
                      ? text.dirty
                      : text.saved}
            </span>
          </span>
          {recoveryProblem ? (
            <Button size="sm" variant="ghost" onPress={() => setReload((value) => value + 1)}>
              {text.retry}
            </Button>
          ) : draft.conflict ? (
            <Button size="sm" variant="ghost" onPress={() => void reloadDraft()}>
              {text.reload}
            </Button>
          ) : null}
          <Button size="sm" variant={dirty ? 'primary' : 'ghost'} isDisabled={!!recoveryProblem || draft.saving || !dirty} onPress={() => void saveDraft()}>
            {text.save}
          </Button>
          <Button size="sm" variant="ghost" isDisabled={draft.saving} onPress={() => setDrafts((prev) => dropDraft(prev, draft.abs))}>
            {text.discard}
          </Button>
        </div>
      ) : null}

      {pathRow}
      {editing && draft ? (
        <CodeEditor
          value={draft.text}
          readOnly={!!recoveryProblem}
          name={name}
          settings={viewSettings}
          onChange={(value) =>
            setDrafts((prev) => patchDraft(prev, draft.abs, (current) => ({ ...current, text: value, failed: false, failure: undefined })))
          }
          onSave={() => { if (!recoveryProblem) void saveDraft() }}
          target={codeTarget}
          commentLabels={commentLabels}
          onComment={addComment}
        />
      ) : (
        <PreviewBody
          view={view}
          text={text}
          remoteImages={remoteImages}
          remoteNoticeInBar={remoteNoticeInBar}
          visible={visible}
          ownsCurrent={ownsCurrent}
          reading={reading}
          settings={viewSettings}
          target={codeTarget}
          hasTabs={tabList.length > 0}
          cwd={owner.cwd}
          revision={reload}
          canvas={canvas}
          generating={liveGenerating}
          draft={liveDraft}
          draftAbs={activeAbs || activePath || ''}
          attachedArtifact={attachedPreview?.artifact}
          restoreRequest={attachedPreview ? restoreAttachedState : undefined}
          focus={liveGenerating ? liveTarget?.focus ?? null : null}
          onOpenArtifact={openArtifact}
          onComment={addComment}
          onReveal={reveal}
          onOpen={open}
          onRetry={() => setReload((value) => value + 1)}
          onViewSource={() => setSourceChoice(true)}
        />
      )}
      {liveGenerating && !canvas ? (
        <div className="v3-preview-live" role="status" data-testid="v3-preview-live">
          <Badge tone="run">
            <Spinner size="xs" />
            {text.liveGenerating}
          </Badge>
        </div>
      ) : null}
      {exportError !== null ? (
        <Notice
          tone="fail"
          compact
          className="v3-preview-export-error"
          data-testid="v3-preview-export-error"
          action={
            <CloseButton size="sm" aria-label={text.closeTab} onPress={() => setExportError(null)} />
          }
        >
          {text.exportPngFailed.replace('{error}', exportError)}
        </Notice>
      ) : null}
    </section>
  )
}

function acceptsCondenseScroll(scroller: HTMLElement): boolean {
  return scroller.clientHeight >= 160 && scroller.scrollHeight > scroller.clientHeight
}

function PreviewBody({
  view,
  text,
  remoteImages,
  remoteNoticeInBar,
  visible,
  ownsCurrent,
  reading,
  settings,
  target,
  hasTabs,
  cwd,
  revision,
  canvas,
  generating,
  draft,
  draftAbs,
  attachedArtifact,
  restoreRequest,
  focus,
  onOpenArtifact,
  onComment,
  onReveal,
  onOpen,
  onRetry,
  onViewSource
}: {
  view: PreviewView
  text: PreviewText
  remoteImages: RemoteImageGroup
  remoteNoticeInBar: boolean
  visible: boolean
  ownsCurrent: boolean
  reading: boolean
  settings: FileViewSettings
  target: CodeViewTarget | null
  hasTabs: boolean
  cwd: string
  revision: number
  canvas: boolean
  generating: boolean
  draft: string | null
  draftAbs: string
  attachedArtifact?: AssistantArtifact
  restoreRequest?: (hash: string) => string | null
  focus: PreviewFocus | null
  onOpenArtifact: (path: string) => void
  onComment: (comment: CodeComment) => void
  onReveal: () => void
  onOpen: () => void
  onRetry: () => void
  onViewSource: () => void
}): ReactElement {
  const emptyTitle = hasTabs ? text.noSelection : text.empty
  const htmlView = (abs: string, name: string): ReactElement =>
    canvas ? (
      <HtmlCanvas abs={abs} name={name} cwd={cwd} labels={text} revision={revision} generating={generating} draft={draft} focus={focus} onOpen={onOpen} onViewSource={onViewSource} />
    ) : (
      <HtmlPreviewFrame key={attachedArtifact?.id} abs={abs} name={attachedArtifact ? `${attachedArtifact.filename} · v${attachedArtifact.version ?? 1}` : name} cwd={cwd} labels={text} revision={revision} draft={draft} focus={focus} follow restoreRequest={restoreRequest} onViewSource={onViewSource} />
    )
  if (draft !== null) {
    return (
      <>
        <PreviewNotes notes={[]} text={text} />
        {htmlView(draftAbs, previewBaseName(draftAbs))}
      </>
    )
  }
  switch (view.kind) {
    case 'empty':
      return <PreviewManifest visible={visible} ownsCurrent={ownsCurrent} title={emptyTitle} notOwner={text.notOwner} onOpen={onOpenArtifact} />
    case 'loading':
      return (
        <div className="v3-preview-loading" data-testid="v3-preview-loading" role="status">
          <Skeleton shape="text" />
          <Skeleton shape="text" width="70%" />
          <Skeleton shape="text" width="85%" />
          <span className="v3-preview-hint">{text.loading}</span>
        </div>
      )
    case 'error':
      return (
        <Notice tone="fail" className="v3-preview-error" data-testid="v3-preview-error">
          {view.message}
        </Notice>
      )
    case 'problem':
      return <ProblemView problem={view.problem} text={text} onRetry={onRetry} onReveal={onReveal} />
    case 'text':
      return (
        <>
          <PreviewNotes notes={view.notes.filter((note) => note !== 'too_large')} text={text} />
          {reading && view.format === 'markdown' ? (
            <MarkdownView view={view} text={text} remoteImages={remoteImages} noticeInBar={remoteNoticeInBar} />
          ) : reading && view.format === 'csv' ? (
            <CsvTableView text={view.text} name={view.name} delimiter={csvDelimiterOf(view.name)} truncated={view.truncated} labels={text} />
          ) : reading && view.format === 'html' ? (
            htmlView(view.abs, view.name)
          ) : reading && view.format === 'svg' ? (
            <SvgView text={view.text} name={view.name} labels={text} onViewSource={onViewSource} />
          ) : (
            <TextView view={view} text={text} settings={settings} target={target} onComment={onComment} />
          )}
        </>
      )
    case 'media':
      return (
        <>
          <PreviewNotes notes={view.notes} text={text} />
          <MediaView key={`${view.abs}:${revision}`} revision={revision} format={view.format} name={view.name} abs={view.abs} cwd={cwd} labels={text} onReveal={onReveal} onOpen={onOpen} />
        </>
      )
    case 'office':
      return <OfficeView view={view.view} labels={text} />
    case 'notebook':
      return (
        <>
          <PreviewNotes notes={view.notes.filter((note) => note !== 'too_large')} text={text} />
          <NotebookView text={view.text} name={view.name} labels={text} />
        </>
      )
    case 'font':
      return (
        <>
          <PreviewNotes notes={view.notes} text={text} />
          <FontPreview abs={view.abs} name={view.name} cwd={cwd} />
        </>
      )
    case 'binary':
      return (
        <EmptyState
          data-testid="v3-preview-binary"
          icon={ARCHIVE_EXT.test(view.name) ? <FileArchive size={20} /> : <FileIcon size={20} />}
          title={text.binary}
          description={formatBytes(view.bytes)}
          action={
            <Button size="sm" variant="secondary" onPress={onOpen}>
              {text.open}
            </Button>
          }
        />
      )
  }
}

function PreviewManifest({ visible, ownsCurrent, title, notOwner, onOpen }: { visible: boolean; ownsCurrent: boolean; title: string; notOwner: string; onOpen: (path: string) => void }): ReactElement {
  const enabled = visible && ownsCurrent
  const artifacts = useStore(useMemo(() => createPreviewManifestSelector(enabled), [enabled]))
  return (
    <EmptyState
      data-testid="v3-preview-empty"
      icon={<Folder size={20} />}
      title={title}
      description={ownsCurrent ? undefined : notOwner}
      action={artifacts.length ? (
        <ul className="v3-preview-manifest" data-testid="v3-preview-manifest">
          {artifacts.map((artifact) => (
            <li key={artifact.id}>
              <ListRow
                icon={<FileText size={14} aria-hidden />}
                trailing={(artifact.version ?? 1) > 1 ? <span className="v3-preview-manifest-version">v{artifact.version}</span> : undefined}
                title={artifact.path}
                onClick={() => onOpen(artifact.path)}
              >
                {artifact.filename}
              </ListRow>
            </li>
          ))}
        </ul>
      ) : undefined}
    />
  )
}

function TextView({
  view,
  text,
  settings,
  target,
  onComment
}: {
  view: Extract<PreviewView, { kind: 'text' }>
  text: PreviewText
  settings: FileViewSettings
  target: CodeViewTarget | null
  onComment: (comment: CodeComment) => void
}): ReactElement {
  const labels = useMemo<CodeViewText>(
    () => ({
      label: text.codeLabel,
      plainNote: text.plainNote,
      fold: text.fold,
      unfold: text.unfold,
      folded: text.folded,
      find: text.find,
      findPlaceholder: text.findPlaceholder,
      findMatchCase: text.findMatchCase,
      findWholeWord: text.findWholeWord,
      findRegexp: text.findRegexp,
      findPrev: text.findPrev,
      findNext: text.findNext,
      findClose: text.findClose,
      findNoResults: text.findNoResults,
      findInvalid: text.findInvalid,
      findStatus: text.findStatus,
      goToLine: text.goToLine,
      goToPlaceholder: text.goToPlaceholder,
      goToInvalid: text.goToInvalid,
      goToInvalidRange: text.goToInvalidRange,
      goToClose: text.goToClose,
      commentOnLine: text.commentOnLine,
      commentOnLines: text.commentOnLines,
      commentPlaceholder: text.commentPlaceholder,
      commentHint: text.commentHint,
      commentCancelText: text.commentCancelText,
      commentMoved: text.commentMoved,
      commentSave: text.commentSave,
      commentCancel: text.commentCancel,
      tooManyLines: text.tooManyLines
    }),
    [text]
  )
  return (
    <div className="v3-preview-text v3-preview-text--code" data-testid="v3-preview-text">
      <CodeView
        key={view.abs}
        text={view.text}
        name={view.name}
        settings={settings}
        firstNumber={view.windowStart ?? 1}
        target={target}
        labels={labels}
        truncatedNote={view.truncated ? text.truncated : undefined}
        onComment={onComment}
      />
    </div>
  )
}

const ARCHIVE_EXT = /\.(zip|7z|rar|tar|gz|tgz|bz2|xz|zst)$/i

const CANVAS_CHOICE_KEY = 'yan.preview.htmlCanvas'

function readCanvasChoice(): boolean | null {
  try {
    const value = localStorage.getItem(CANVAS_CHOICE_KEY)
    return value === '1' ? true : value === '0' ? false : null
  } catch {
    return null
  }
}

function writeCanvasChoice(value: boolean): void {
  try {
    localStorage.setItem(CANVAS_CHOICE_KEY, value ? '1' : '0')
  } catch {
    return
  }
}

function viewSettingsMenu(
  settings: FileViewSettings,
  set: <K extends keyof FileViewSettings>(key: K, value: FileViewSettings[K]) => void,
  text: PreviewText
): PaneMenuItem[] {
  const toggle = (key: 'wordWrap' | 'indentGuides' | 'showWhitespace' | 'scrollPastEnd' | 'previewTabs', label: string): PaneMenuItem => ({
    id: `preview-view:${key}`,
    label,
    checked: settings[key],
    onAction: () => {
      set(key, !settings[key])
      if (key === 'previewTabs' && settings.previewTabs) usePreviewBindings.getState().keepAll()
    }
  })
  return [
    toggle('wordWrap', text.wordWrap),
    toggle('indentGuides', text.indentGuides),
    toggle('showWhitespace', text.showWhitespace),
    toggle('scrollPastEnd', text.scrollPastEnd),
    ...FILE_TAB_SIZES.map((size) => ({
      id: `preview-view:tab${size}`,
      label: text.tabSize.replace('{n}', String(size)),
      checked: settings.tabSize === size,
      onAction: () => set('tabSize', size)
    })),
    toggle('previewTabs', text.previewTabs)
  ]
}

function PreviewNotes({ notes, text }: { notes: PreviewNote[]; text: PreviewText }): ReactElement | null {
  if (!notes.length) return null
  return (
    <div className="v3-preview-notes" data-testid="v3-preview-notes">
      {notes.map((note) => (
        <Notice key={note} tone={note === 'encoding' ? 'stall' : 'info'} className="v3-preview-banner">
          {note === 'outside' ? text.outsideRoot : note === 'encoding' ? text.encodingNote : text.truncated}
        </Notice>
      ))}
    </div>
  )
}

function problemTitle(problem: PreviewProblem, text: PreviewText): string {
  return problem.kind === 'missing'
      ? text.missing
      : problem.kind === 'directory'
        ? text.directory
        : problem.kind === 'unreadable'
          ? text.unreadable
          : problem.kind === 'invalid'
            ? text.invalidPath
            : problem.kind === 'not_file'
              ? text.notFile
              : text.failed
}

function ProblemView({ problem, text, onRetry, onReveal }: { problem: PreviewProblem; text: PreviewText; onRetry: () => void; onReveal: () => void }): ReactElement {
  const title = problemTitle(problem, text)
  const description =
    problem.kind === 'missing' ? (problem.creatable ? text.missingCreatable : text.missingHint) : problem.kind === 'failed' ? problem.message : undefined
  return (
    <EmptyState
      data-testid={'v3-preview-problem-' + problem.kind}
      icon={<FileText size={20} />}
      title={title}
      description={description}
      action={
        problem.kind === 'directory' || problem.kind === 'invalid' || problem.kind === 'not_file' ? undefined : (
          <>
            <Button size="sm" variant="secondary" onPress={onRetry}>
              {text.retry}
            </Button>
            {problem.kind === 'unreadable' ? (
              <Button size="sm" variant="secondary" onPress={onReveal} data-testid="v3-preview-problem-reveal">
                {text.reveal}
              </Button>
            ) : null}
          </>
        )
      }
    />
  )
}

function RemoteImagesNotice({ group, text, inBar = false }: { group: RemoteImageGroup; text: PreviewText; inBar?: boolean }): ReactElement | null {
  const summary = useRemoteImageGroupSummary(group)
  const hosts = summary.hosts.join('\n')
  const chip = (state: string, count: number, label: string, action?: { label: string; run: () => void; testId?: string }): ReactElement => {
    const hint = action ? `${label} \u00b7 ${action.label}` : label
    return (
      <Button
        size="sm"
        variant="ghost"
        className="v3-preview-remote-chip ui-num"
        icon={state === 'loading' ? <Spinner size="sm" /> : <ImageOff size={14} />}
        aria-label={hint}
        tooltip={hosts ? `${hint}\n${hosts}` : hint}
        isDisabled={!action}
        onPress={action?.run}
        data-testid="v3-preview-remote-images"
        data-state={state}
      >
        <span data-testid={action?.testId}>{count}</span>
      </Button>
    )
  }
  const notice = (state: string, label: string, action?: { label: string; run: () => void; testId?: string }, count = 0): ReactElement => inBar ? chip(state, count, label, action) : (
    <Notice
      variant="hint"
      loading={state === 'loading'}
      icon={<ImageOff size={12} />}
      className={inBar ? 'v3-preview-remote v3-preview-remote--bar' : 'v3-preview-remote'}
      data-testid="v3-preview-remote-images"
      data-state={state}
    >
      <span className="v3-preview-remote__label" title={hosts}>{label}</span>
      {action ? (
        <>
          <span aria-hidden="true">{' \u00b7 '}</span>
          <Button size="xs" variant="plain" className="v3-preview-remote__action" onPress={action.run} data-testid={action.testId}>
            {action.label}
          </Button>
        </>
      ) : null}
    </Notice>
  )
  if (summary.blocked > 0) {
    return notice('blocked', text.remoteImagesBlocked.replace('{count}', String(summary.blocked)), {
      label: text.remoteImagesLoadAll,
      run: () => group.loadBlocked(),
      testId: 'v3-preview-remote-load-all'
    }, summary.blocked)
  }
  if (summary.loading > 0) return notice('loading', text.remoteImagesLoading.replace('{count}', String(summary.loading)), undefined, summary.loading)
  if (summary.failed > 0) {
    const label = text.remoteImagesFailed.replace('{count}', String(summary.failed))
    return notice('failed', label, { label: text.remoteImagesRetry, run: () => group.retryFailed() }, summary.failed)
  }
  return null
}

function MarkdownView({
  view,
  text,
  remoteImages,
  noticeInBar
}: {
  view: Extract<PreviewView, { kind: 'text' }>
  text: PreviewText
  remoteImages: RemoteImageGroup
  noticeInBar: boolean
}): ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  return (
    <div ref={scrollRef} className="v3-preview-text v3-preview-reading" data-testid="v3-preview-markdown">
      <div className="v3-preview-doc">
        <DocOutline scrollRef={scrollRef} bodyRef={bodyRef} label={text.docOutline} />
        <div className="v3-preview-doc-body">
          {noticeInBar ? null : <RemoteImagesNotice group={remoteImages} text={text} />}
          <div ref={bodyRef} className="v3-preview-md">
            <RemoteImageGroupScope group={remoteImages}>
              <Markdown text={view.text} sourceCwd={parentDir(view.abs)} allowHtml />
            </RemoteImageGroupScope>
          </div>
          {view.truncated ? <div className="v3-preview-note">{text.truncated}</div> : null}
        </div>
      </div>
    </div>
  )
}

