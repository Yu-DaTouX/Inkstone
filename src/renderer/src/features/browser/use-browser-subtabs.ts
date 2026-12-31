import { useRef } from 'react'
import { isBlankAddress } from '../../../../shared/browser-navigation'
import type { BrowserState } from '../../../../shared/ipc'
import { usePaneChrome, usePaneSubTabs } from '../workbench/pane-chrome'
import type { PanelSubTab } from '../../state/panel-subtabs'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0'])

function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** 右栏里每个网页直接是一个右栏标签：把网页列表交给右栏标签条，切换、关闭、新开都走这里 */
export function useBrowserSubTabs(state: BrowserState, live: boolean, newTabLabel: string, sessionId?: string): void {
  const chrome = usePaneChrome()
  const tabs = state.tabs ?? []
  const items: PanelSubTab[] = tabs.map((tab) => {
    const blank = isBlankAddress(tab.url)
    const title = isBlankAddress(tab.title) ? '' : tab.title
    const label = title || (blank ? newTabLabel : tab.url)
    const host = blank ? '' : siteHost(tab.url)
    return {
      id: tab.id,
      label,
      detail: !blank && tab.url !== label ? `${label}\n${tab.url}` : label,
      ...(blank ? {} : { pageUrl: tab.url }),
      ...(tab.favicon ? { favicon: tab.favicon } : {}),
      ...(host ? { site: LOOPBACK_HOSTS.has(host) ? title || host : host } : {})
    }
  })
  const liveRef = useRef(live)
  liveRef.current = live
  const countRef = useRef(items.length)
  countRef.current = items.length
  const activeRef = useRef(state.activeTabId)
  activeRef.current = state.activeTabId
  usePaneSubTabs(
    live && items.length
      ? {
          items,
          active: state.activeTabId ?? null,
          actions: {
            select: (id) => {
              if (liveRef.current && id !== activeRef.current) void window.yan.browser.switchTab(id, sessionId)
            },
            close: (id) => {
              if (!liveRef.current) return
              const last = countRef.current <= 1
              void window.yan.browser.closeTab(id, sessionId)
              if (last) chrome?.close?.()
            },
            closeOthers: (id) => {
              if (!liveRef.current) return
              const others = items.map((item) => item.id).filter((item) => item !== id)
              void (async () => {
                for (const other of others) await window.yan.browser.closeTab(other, sessionId).catch(() => undefined)
                if (activeRef.current !== id) await window.yan.browser.switchTab(id, sessionId).catch(() => undefined)
              })()
            },
            create: () => {
              if (liveRef.current) void window.yan.browser.newTab(undefined, sessionId)
            }
          }
        }
      : null
  )
}
