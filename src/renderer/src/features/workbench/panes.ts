import { createElement, Suspense, type ComponentType, type JSX } from 'react'
import { preloadable } from '../../lib/preloadable'
import type {
  BranchPaneProps,
  BrowserPaneProps,
  ChangesPaneProps,
  ContextPaneProps,
  DevicePaneProps,
  FilesPaneProps,
  LogsPaneProps,
  PreviewPaneProps,
  PullRequestsPaneProps,
  QuotaPaneProps,
  TerminalPaneProps,
  WorkbenchPaneComponents,
  WorkspaceOwner
} from './types'

function lazyPane<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  const entry = preloadable<P>(load)
  return function LazyPane(props: P): JSX.Element {
    return createElement(Suspense, { fallback: null }, createElement(entry.Component, props))
  }
}

export const WORKBENCH_PANES: WorkbenchPaneComponents = {
  changes: lazyPane<ChangesPaneProps>(() => import('../changes/ChangesPane').then((mod) => ({ default: mod.ChangesPane }))),
  terminal: lazyPane<TerminalPaneProps>(() => import('../terminal/TerminalPane').then((mod) => ({ default: mod.TerminalPane }))),
  files: lazyPane<FilesPaneProps>(() => import('../files/FilesPane').then((mod) => ({ default: mod.FilesPane }))),
  browser: lazyPane<BrowserPaneProps>(() => import('../browser/BrowserPane').then((mod) => ({ default: mod.BrowserPane }))),
  preview: lazyPane<PreviewPaneProps>(() => import('../preview/PreviewPane').then((mod) => ({ default: mod.PreviewPane }))),
  context: lazyPane<ContextPaneProps>(() => import('./ContextPane').then((mod) => ({ default: mod.ContextPane }))),
  branch: lazyPane<BranchPaneProps>(() => import('./BranchPane').then((mod) => ({ default: mod.BranchPane }))),
  logs: lazyPane<LogsPaneProps>(() => import('./LogsPane').then((mod) => ({ default: mod.LogsPane }))),
  quota: lazyPane<QuotaPaneProps>(() => import('./QuotaPane').then((mod) => ({ default: mod.QuotaPane }))),
  device: lazyPane<DevicePaneProps>(() => import('../device/DevicePane').then((mod) => ({ default: mod.DevicePane }))),
  pullRequests: lazyPane<PullRequestsPaneProps>(() => import('../github/PullRequestsPane').then((mod) => ({ default: mod.PullRequestsPane }))),
  trace: lazyPane<{ owner: WorkspaceOwner; visible?: boolean }>(() => import('./TracePane').then((mod) => ({ default: mod.TracePane })))
}
