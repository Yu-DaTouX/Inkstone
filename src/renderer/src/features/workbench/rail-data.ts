import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitPathScreen } from '../../../../shared/git'
import type { UIMessage, UIToolCall } from '../../../../shared/ipc'
import { callPath, callFileDiffs, isInsideCwd, scopedPathKey } from '../session/turn-changes'
import { createTurnProjector, type AssistantTurn } from '../../../../shared/turns'
import { countedProcessCalls } from '../session/tool-run-model'
import { turnChangeSet } from '../session/turn-process'

export interface RailChangedFile {
  path: string
  added: number | null
  removed: number | null
  untracked: boolean
}

export interface RailLineTotals {
  added: number
  removed: number
  files: number
  entries: RailChangedFile[]
}

export function sameToolStructure(previous: readonly UIMessage[], next: readonly UIMessage[]): boolean {
  if (previous === next) return true
  if (previous.length !== next.length) return false
  for (let index = 0; index < next.length; index++) {
    const a = previous[index]
    const b = next[index]
    if (a === b) continue
    if (!!a.text?.trim() !== !!b.text?.trim()) return false
    const left = a as unknown as Record<string, unknown>
    const right = b as unknown as Record<string, unknown>
    const keys = new Set([...Object.keys(left), ...Object.keys(right)])
    for (const key of keys) {
      if (key !== 'text' && key !== 'thinking' && left[key] !== right[key]) return false
    }
  }
  return true
}

export function useToolStructureMessages(messages: readonly UIMessage[]): readonly UIMessage[] {
  const ref = useRef(messages)
  if (!sameToolStructure(ref.current, messages)) ref.current = messages
  return ref.current
}

// 投影器按消息对象身份逐组校验，结果只取决于传入的消息，跨会话共用不会串数据；已完成回合的统计随回合对象缓存。
const projectRailTurns = createTurnProjector()
const stepCounts = new WeakMap<AssistantTurn, number>()
const changeSets = new WeakMap<AssistantTurn, { root: string | undefined; changes: ReturnType<typeof turnChangeSet> }>()

function assistantTurns(messages: readonly UIMessage[]): AssistantTurn[] {
  return projectRailTurns([...messages]).filter((turn): turn is AssistantTurn => turn.kind === 'assistant')
}

function stepCount(turn: AssistantTurn): number {
  let steps = stepCounts.get(turn)
  if (steps === undefined) stepCounts.set(turn, steps = countedProcessCalls(turn.tools).length)
  return steps
}

function changeSet(turn: AssistantTurn, root: string | undefined): ReturnType<typeof turnChangeSet> {
  const saved = changeSets.get(turn)
  if (saved && saved.root === root) return saved.changes
  const changes = turnChangeSet(turn, root)
  changeSets.set(turn, { root, changes })
  return changes
}

export function railOperationCounts(messages: readonly UIMessage[]): { turns: number; steps: number } {
  const turns = assistantTurns(messages)
  return {
    turns: turns.length,
    steps: turns.reduce((sum, turn) => sum + stepCount(turn), 0)
  }
}

export function sessionLineTotals(messages: readonly UIMessage[], cwd?: string): RailLineTotals {
  const turns = assistantTurns(messages)
  const files = new Map<string, RailChangedFile>()
  let countable = true
  for (const turn of turns) {
    const root = turn.response?.sourceCwd || cwd
    const changes = changeSet(turn, root)
    if (!changes) continue
    if (changes.added < 0 || changes.removed < 0) countable = false
    for (const file of changes.files) {
      const key = scopedPathKey(file.path, root) ?? file.path
      const previous = files.get(key)
      const path = previewPath(file.path, root, cwd)
      files.set(key, {
        path: previous?.path ?? path,
        added: previous?.added === null || file.added < 0 ? null : (previous?.added ?? 0) + file.added,
        removed: previous?.removed === null || file.removed < 0 ? null : (previous?.removed ?? 0) + file.removed,
        untracked: file.status === 'created'
      })
    }
  }
  const entries = [...files.values()]
  return {
    added: countable ? entries.reduce((sum, file) => sum + (file.added ?? 0), 0) : -1,
    removed: countable ? entries.reduce((sum, file) => sum + (file.removed ?? 0), 0) : -1,
    files: entries.length,
    entries
  }
}

export interface RailOutput {
  path: string
  at: number
}

const SKIP_DIRS = new Set(['.tmp', '.local-docs', 'node_modules', '.git', 'out', 'dist', 'build', 'release'])
const DRAFT_DIRS = new Set(['.claude', '.codex', '.gemini', '.cursor', '.pi', 'scratchpad', '.scratchpad', 'scratch'])
const LOCK_FILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'cargo.lock',
  'poetry.lock',
  'pipfile.lock',
  'uv.lock',
  'composer.lock',
  'gemfile.lock',
  'flake.lock'
])
const TEMP_ROOTS = [
  /^[a-z]:\/users\/[^/]+\/appdata\/local\/temp(\/|$)/,
  /^[a-z]:\/windows\/temp(\/|$)/,
  /^\/tmp(\/|$)/,
  /^\/var\/tmp(\/|$)/,
  /^\/var\/folders(\/|$)/,
  /^\/private\/tmp(\/|$)/,
  /^\/private\/var\/folders(\/|$)/
]

function isAbsolutePath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]|^[\\/]/.test(path)
}

function previewPath(path: string, root?: string, cwd?: string): string {
  return root && root !== cwd && !isAbsolutePath(path) ? `${root.replace(/[\\/]+$/, '')}/${path}` : path
}

function pathParts(path: string): string[] {
  const parts: string[] = []
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part.toLowerCase())
  }
  return parts
}

function normalizedAbsolute(path: string): string {
  const parts = pathParts(path)
  return /^[a-zA-Z]:/.test(path) ? parts.join('/') : `/${parts.join('/')}`
}

function relativeParts(path: string, cwd: string): string[] {
  if (!isAbsolutePath(path)) return pathParts(path)
  return pathParts(path).slice(pathParts(cwd).length)
}

function isTempPath(path: string): boolean {
  if (!isAbsolutePath(path)) return false
  const normalized = normalizedAbsolute(path)
  return TEMP_ROOTS.some((root) => root.test(normalized))
}

function isNoiseFile(name: string): boolean {
  return name.endsWith('.log') || name.endsWith('.lock') || LOCK_FILES.has(name)
}

export function isScratchOutput(path: string, cwd?: string): boolean {
  const parts = pathParts(path)
  const name = parts[parts.length - 1] ?? ''
  if (!name || isNoiseFile(name)) return true
  const root = cwd?.trim() ? cwd : ''
  if (root && isInsideCwd(path, root)) {
    const dirs = relativeParts(path, root).slice(0, -1)
    return dirs.some((dir) => SKIP_DIRS.has(dir) || DRAFT_DIRS.has(dir))
  }
  if (isTempPath(path)) return true
  const dirs = parts.slice(0, -1)
  if (!root) return dirs.some((dir) => SKIP_DIRS.has(dir) || DRAFT_DIRS.has(dir))
  return dirs.some((dir) => DRAFT_DIRS.has(dir))
}

function callTime(call: UIToolCall, message: UIMessage): number {
  return call.endedAt ?? call.startedAt ?? message.timestamp ?? 0
}

export function outputCandidates(messages: readonly UIMessage[], cwd?: string): RailOutput[] {
  const calls: UIToolCall[] = []
  const created = new Map<string, RailOutput & { seq: number }>()
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.toolCalls) continue
    for (const call of message.toolCalls) {
      calls.push(call)
      if (call.status === 'running' || call.status === 'pending') continue
      const root = message.sourceCwd || cwd
      for (const diff of callFileDiffs(call)) {
        if (!diff || diff.status === 'unchanged') continue
        const path = previewPath(diff.path || callPath(call) || call.id, root, cwd)
        const key = scopedPathKey(path, root) ?? path
        const previous = created.get(key)
        if (diff.status === 'deleted') created.delete(key)
        else if (previous || diff.status === 'created') {
          created.set(key, { path: previous?.path ?? path, at: callTime(call, message), seq: calls.length })
        }
      }
    }
  }
  if (calls.length === 0) return []
  const requests = requestFilesOf(calls)
  return [...created.values()]
    .filter((file) => !requests.some((request) => samePathTail(file.path, request)))
    .filter((file) => !isScratchOutput(file.path, cwd))
    .sort((a, b) => b.at - a.at || b.seq - a.seq)
    .map(({ path, at }) => ({ path, at }))
}

export interface OutputScreenState {
  checked: ReadonlySet<string>
  ignored: ReadonlySet<string>
  missing: ReadonlySet<string>
  pending: boolean
}

export function visibleOutputs(
  candidates: readonly RailOutput[],
  screen: OutputScreenState | null,
  dismissed: readonly string[]
): RailOutput[] {
  const removed = new Set(dismissed)
  return candidates.filter((output) => {
    if (removed.has(output.path)) return false
    if (!screen) return true
    if (screen.ignored.has(output.path) || screen.missing.has(output.path)) return false
    return !screen.pending || screen.checked.has(output.path)
  })
}

export function screenState(paths: readonly string[], result: GitPathScreen, pending: boolean): OutputScreenState {
  return { checked: new Set(paths), ignored: new Set(result.ignored), missing: new Set(result.missing), pending }
}

export function useOutputScreen(cwd: string | null, paths: readonly string[], refreshKey: string): OutputScreenState | null {
  const key = paths.join('\n')
  const [state, setState] = useState<{ cwd: string | null; key: string; paths: readonly string[]; result: GitPathScreen } | null>(null)
  const [loading, setLoading] = useState(false)
  const available = typeof window !== 'undefined' && typeof window.yan?.git?.screenPaths === 'function'
  useEffect(() => {
    const git = window.yan?.git
    if (!cwd || !available || !git || paths.length === 0) {
      setLoading(false)
      return undefined
    }
    let alive = true
    setLoading(true)
    const list = key.split('\n')
    git
      .screenPaths(cwd, list)
      .then((result) => {
        if (!alive) return
        setState({ cwd, key, paths: list, result: { ignored: result?.ignored ?? [], missing: result?.missing ?? [] } })
        setLoading(false)
      })
      .catch(() => {
        if (!alive) return
        setState({ cwd, key, paths: list, result: { ignored: [], missing: [] } })
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [cwd, key, refreshKey, available])
  if (!cwd || !available) return null
  const current = state && state.cwd === cwd ? state : null
  return screenState(current?.paths ?? [], current?.result ?? { ignored: [], missing: [] }, loading || current?.key !== key)
}

const DISMISSED_PREFIX = 'inkstone.v3.rail.outputs.dismissed:'
const MAX_DISMISSED = 200

export function dismissedStorageKey(sessionKey: string): string {
  return `${DISMISSED_PREFIX}${sessionKey}`
}

export function parseDismissed(raw: string | null): string[] {
  if (!raw) return []
  try {
    const value = JSON.parse(raw) as unknown
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(-MAX_DISMISSED) : []
  } catch {
    return []
  }
}

export function addDismissed(list: readonly string[], path: string): string[] {
  return [...list.filter((item) => item !== path), path].slice(-MAX_DISMISSED)
}

function readDismissed(sessionKey: string): string[] {
  if (!sessionKey || typeof localStorage === 'undefined') return []
  try {
    return parseDismissed(localStorage.getItem(dismissedStorageKey(sessionKey)))
  } catch {
    return []
  }
}

export function useDismissedOutputs(sessionKey: string): [string[], (path: string) => void] {
  'use no memo' // 切换会话的首帧直接读 localStorage
  const [state, setState] = useState(() => ({ key: sessionKey, list: readDismissed(sessionKey) }))
  const current = state.key === sessionKey ? state.list : readDismissed(sessionKey)
  useEffect(() => {
    if (state.key !== sessionKey) setState({ key: sessionKey, list: readDismissed(sessionKey) })
  }, [sessionKey, state.key])
  const dismiss = useCallback(
    (path: string) => {
      const next = addDismissed(readDismissed(sessionKey), path)
      setState({ key: sessionKey, list: next })
      if (!sessionKey || typeof localStorage === 'undefined') return
      try {
        localStorage.setItem(dismissedStorageKey(sessionKey), JSON.stringify(next))
      } catch {
        return
      }
    },
    [sessionKey]
  )
  return [current, dismiss]
}

const REQUEST_FILE = /--request-file[=\s]+("[^"]+"|'[^']+'|[^\s;&|]+)/g

function commandText(call: UIToolCall): string {
  const args = call.args as Record<string, unknown> | undefined
  if (!args || typeof args !== 'object') return ''
  return ['command', 'cmd', 'script', 'code'].map((key) => args[key]).filter((value): value is string => typeof value === 'string').join('\n')
}

export function requestFilesOf(calls: readonly UIToolCall[]): string[] {
  const found: string[] = []
  for (const call of calls) {
    for (const match of commandText(call).matchAll(REQUEST_FILE)) found.push(match[1].replace(/^["']|["']$/g, ''))
  }
  return found
}

function normalizedTail(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').toLowerCase()
}

function samePathTail(path: string, request: string): boolean {
  const a = normalizedTail(path)
  const b = normalizedTail(request)
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`)
}

export function outputName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function sameNameHints(paths: readonly string[]): Map<string, string> {
  const split = paths.map((path) => ({ path, parts: path.split(/[\\/]+/).filter(Boolean) }))
  const groups = new Map<string, typeof split>()
  for (const item of split) {
    const name = (item.parts.at(-1) ?? item.path).toLowerCase()
    groups.set(name, [...(groups.get(name) ?? []), item])
  }
  const hints = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const deepest = Math.max(...group.map((item) => item.parts.length - 1))
    const hintAt = (item: (typeof split)[number], depth: number): string => item.parts.slice(Math.max(0, item.parts.length - 1 - depth), -1).join('/')
    let depth = 1
    while (depth < deepest && new Set(group.map((item) => hintAt(item, depth).toLowerCase())).size < group.length) depth++
    for (const item of group) {
      const hint = hintAt(item, depth)
      if (hint) hints.set(item.path, hint)
    }
  }
  return hints
}

export function outputFolder(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.length > 1 ? parts[parts.length - 2] : ''
}
