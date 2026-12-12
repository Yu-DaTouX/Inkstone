import { reportUnsavedEditor } from '../editor/unsaved-registry'
import { dropCleanDrafts, EMPTY_PREVIEW_DRAFTS, unsavedDraftPaths, type PreviewDrafts } from './preview-drafts'

// Pane lifetime is shorter than a draft's. Never persist source text to browser storage.
const drafts = new Map<string, PreviewDrafts>()
const listeners = new Map<string, Set<() => void>>()

export function previewDraftStore(scope: string) {
  const getSnapshot = (): PreviewDrafts => drafts.get(scope) ?? EMPTY_PREVIEW_DRAFTS
  const update = (change: (current: PreviewDrafts) => PreviewDrafts): void => {
    const previous = getSnapshot()
    const next = change(previous)
    if (next === previous) return
    const subscribers = listeners.get(scope)
    // A write can settle after the last pane was closed.
    const retained = subscribers ? next : dropCleanDrafts(next, () => false)
    if (retained.size) drafts.set(scope, retained)
    else drafts.delete(scope)
    const before = new Set(unsavedDraftPaths(previous))
    const after = new Set(unsavedDraftPaths(retained))
    for (const path of before) if (!after.has(path)) reportUnsavedEditor(`preview:${scope}\0${path}`, null)
    for (const path of after) if (!before.has(path)) reportUnsavedEditor(`preview:${scope}\0${path}`, path)
    subscribers?.forEach((notify) => notify())
  }
  const subscribe = (notify: () => void): (() => void) => {
    const subscribers = listeners.get(scope) ?? new Set<() => void>()
    listeners.set(scope, subscribers)
    subscribers.add(notify)
    return () => {
      if (!subscribers.delete(notify) || subscribers.size) return
      listeners.delete(scope)
      update((current) => dropCleanDrafts(current, () => false))
    }
  }
  return { getSnapshot, update, subscribe }
}
