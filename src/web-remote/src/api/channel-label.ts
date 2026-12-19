import { pick } from '@shared/ui-lang'

/** 配对链接里带了哪几条路：内网（Tailscale、局域网、Radmin）直连和公网中继 */
export function channelLabel(direct: boolean, relay: boolean): string {
  const ways = [direct ? pick('内网', 'Private network') : '', relay ? pick('公网中继', 'Public relay') : ''].filter(Boolean)
  return `${pick('通道：', 'Channel: ')}${ways.join(' + ')}`
}
