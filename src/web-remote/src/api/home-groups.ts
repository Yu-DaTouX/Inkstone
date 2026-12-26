import type { SessionListItem } from './client'

export type HomeMark = 'ask' | 'running' | 'unread' | null
export interface HomeGroup {
  key: string
  title: string
  items: SessionListItem[]
  /** 有值时是项目组：可以折叠，也能直接在里面新建 */
  project?: { id?: string }
}

export const sessionTime = (s: SessionListItem): number => s.lastActivityAt || s.updatedAt

const midnight = (at: number): number => new Date(at).setHours(0, 0, 0, 0)

function bucket(at: number, now: number): string {
  // 夏令时切换那天不是整 24 小时，四舍五入到天
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000)
  return days <= 0 ? '今天' : days === 1 ? '昨天' : days < 7 ? '最近 7 天' : '更早'
}

/** 和安卓 core/Digest.kt 同一套规则：每个会话只出现一次，等你处理的永远最前，其次是置顶，再按状态或项目分 */
export function homeGroups(
  sessions: readonly SessionListItem[], byProject: boolean,
  projectName: (s: SessionListItem) => string, mark: (s: SessionListItem) => HomeMark, now = Date.now()
): HomeGroup[] {
  const groups = new Map<string, HomeGroup>()
  const put = (key: string, title: string, s: SessionListItem, project?: HomeGroup['project']): void => {
    const group = groups.get(key)
    if (group) group.items.push(s)
    else groups.set(key, { key, title, items: [s], ...(project ? { project } : {}) })
  }
  for (const s of [...sessions].sort((a, b) => sessionTime(b) - sessionTime(a))) {
    const state = mark(s)
    if (state === 'ask') put('ask', '等你处理', s)
    else if (s.pinned) put('pinned', '已置顶', s)
    else if (byProject) put(`p:${s.projectId ?? `cwd:${s.cwdName ?? ''}`}`, projectName(s) || '其他', s, { id: s.projectId })
    else if (state === 'running') put('running', '运行中', s)
    else if (state === 'unread') put('unread', '未读', s)
    else {
      const day = bucket(sessionTime(s), now)
      put(`d:${day}`, day, s)
    }
  }
  const order = ['ask', 'pinned', 'running', 'unread']
  // sort 稳定：项目组和日期组保持按最近活动排的先后
  const rank = (g: HomeGroup): number => { const at = order.indexOf(g.key); return at < 0 ? order.length : at }
  return [...groups.values()].sort((a, b) => rank(a) - rank(b))
}

export function agoText(at: number, now = Date.now()): string {
  if (!at) return ''
  const mins = Math.floor(Math.max(0, now - at) / 60_000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟`
  if (mins < 1440) return `${Math.floor(mins / 60)} 小时`
  if (mins < 43_200) return `${Math.floor(mins / 1440)} 天`
  return `${Math.floor(mins / 43_200)} 个月`
}
