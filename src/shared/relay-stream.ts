// 加密隧道里的 TCP 字节流：控制端经同一条端到端加密通道连被控电脑本机的 sshd，中继看不到内容。
// 被控端只连本机 sshd 的端口，且只对被控端打开了 SSH 开关的设备放行。
// 帧（都在加密通道内）：
//   控制端 → 被控端：{ t: 'tcp', id, op: 'open' } / { t: 'tcp', id, op: 'data', d } / { t: 'tcp', id, op: 'end' }
//   被控端 → 控制端：{ t: 'tcp', id, op: 'ok' } / { t: 'tcp', id, op: 'data', d } / { t: 'tcp', id, op: 'end', error? }
// d 是 base64 的原始字节

export const RELAY_TCP_MAX_STREAMS = 4
/** 一帧里最多带多少原始字节 */
export const RELAY_TCP_CHUNK = 32 * 1024
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export type RelayTcpOp = 'open' | 'ok' | 'data' | 'end'

export interface RelayTcpFrame {
  t: 'tcp'
  id: string
  op: RelayTcpOp
  d?: string
  error?: string
}

/** 认得出的流帧原样返回，其余返回 null */
export function relayTcpFrame(msg: Record<string, unknown>): RelayTcpFrame | null {
  if (msg.t !== 'tcp' || typeof msg.id !== 'string' || !ID_RE.test(msg.id)) return null
  if (msg.op !== 'open' && msg.op !== 'ok' && msg.op !== 'data' && msg.op !== 'end') return null
  if (msg.op === 'data' && typeof msg.d !== 'string') return null
  return {
    t: 'tcp',
    id: msg.id,
    op: msg.op,
    ...(typeof msg.d === 'string' ? { d: msg.d } : {}),
    ...(typeof msg.error === 'string' ? { error: msg.error.slice(0, 300) } : {})
  }
}
