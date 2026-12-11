import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import type { WatchStatus } from '../../../../shared/session-watch'

export interface WatchText {
  menuShare: string
  paletteShare: string
  paletteJoin: string
  shareTitle: string
  shareLead: string
  shareStart: string
  shareStop: string
  shareStopped: string
  shareInviteLabel: string
  shareInviteHint: string
  copy: string
  copied: string
  viewers: string
  viewersEmpty: string
  removeViewer(name: string): string
  openDeviceSettings: string
  close: string
  joinTitle: string
  joinLead: string
  joinLabel: string
  joinPlaceholder: string
  join: string
  cancel: string
  leave: string
  readOnly: string
  host(name: string): string
  status: Record<WatchStatus, string>
  pending(n: number): string
  empty: string
  waiting: string
  noSession: string
}

const [ZH, EN] = defineLabels<WatchText>({
  menuShare: ['共享给别人旁观…', 'Share for watching…'],
  paletteShare: ['共享当前会话给别人旁观', 'Share this session for watching'],
  paletteJoin: ['加入共享会话（旁观）', 'Join a shared session (watch)'],
  shareTitle: ['共享会话', 'Share session'],
  shareLead: [
    '把邀请发给另一台装了砚的电脑，对方能实时看到这个会话的消息流，但不能发消息、不能操作。停止共享后邀请立即失效。',
    'Send the invite to another computer running Inkstone. They see this session’s message stream live, but cannot send messages or act. Stopping sharing voids the invite at once.',
  ],
  shareStart: ['开始共享', 'Start sharing'],
  shareStop: ['停止共享', 'Stop sharing'],
  shareStopped: ['已停止共享', 'Sharing stopped'],
  shareInviteLabel: ['邀请', 'Invite'],
  shareInviteHint: ['对方在命令面板里选「加入共享会话」，粘贴这段邀请即可。两台电脑需在同一个 Tailscale 或 Radmin 网络里。移出旁观者后会换成新邀请，旧的就不能再用了。', 'They choose “Join a shared session” in the command palette and paste this invite. Both computers must be on the same Tailscale or Radmin network. Removing a viewer replaces this invite, and the old one stops working.'],
  copy: ['复制邀请', 'Copy invite'],
  copied: ['已复制', 'Copied'],
  viewers: ['正在旁观', 'Watching now'],
  viewersEmpty: ['还没有人加入', 'Nobody has joined yet'],
  removeViewer: [(name) => `移出 ${name}`, (name) => `Remove ${name}`],
  openDeviceSettings: ['打开设备设置', 'Open device settings'],
  close: ['关闭', 'Close'],
  joinTitle: ['加入共享会话', 'Join a shared session'],
  joinLead: ['粘贴对方发来的邀请。旁观是只读的：能看到 AI 的消息流，不能发消息。', 'Paste the invite you received. Watching is read-only: you see the AI’s message stream and cannot send messages.'],
  joinLabel: ['邀请', 'Invite'],
  joinPlaceholder: ['inkstone-watch:…', 'inkstone-watch:…'],
  join: ['加入旁观', 'Start watching'],
  cancel: ['取消', 'Cancel'],
  leave: ['退出旁观', 'Stop watching'],
  readOnly: ['只读旁观', 'Read-only'],
  host: [(name) => `来自 ${name}`, (name) => `From ${name}`],
  status: {
    connecting: ['正在连接', 'Connecting'],
    live: ['实时', 'Live'],
    reconnecting: ['正在重连', 'Reconnecting'],
    ended: ['已结束', 'Ended'],
    failed: ['连接失败', 'Failed'],
  },
  pending: [(n) => (n > 1 ? `主机那边有 ${n} 个确认或提问待处理` : '主机那边有一个确认或提问待处理'), (n) => (n > 1 ? `${n} confirmations or questions are waiting on the host` : 'A confirmation or question is waiting on the host')],
  empty: ['这个会话还没有消息', 'No messages in this session yet'],
  waiting: ['正在读取会话…', 'Loading the session…'],
  noSession: ['先打开一个会话再共享', 'Open a session before sharing']
})

export function watchText(lang: Lang): WatchText {
  return lang === 'en-US' ? EN : ZH
}
