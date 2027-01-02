import { RelayError, type RelayTunnel } from '../shared/remote-tunnel-client'

export function retryDelay(base: number, random = Math.random()): number {
  return Math.min(60_000, Math.round(base * (0.8 + 0.4 * random)))
}

// 恢复只持有握手和 ping 的能力，不接收上一次请求或命令。
export class RemoteReconnect {
  private timer?: ReturnType<typeof setTimeout>
  private running = false
  private stopped = false
  private failures = 0

  constructor(
    private readonly tunnel: Pick<RelayTunnel, 'connected' | 'connect' | 'checkNetwork'>,
    private readonly update: (state: 'online' | 'offline' | 'revoked', error?: string) => void,
    private readonly initialMs = 5000
  ) {}

  private cancel(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  stop(): void {
    this.stopped = true
    this.cancel()
  }

  online(): void {
    if (this.stopped) return
    this.cancel()
    this.failures = 0
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.probe('idle')
    }, 60_000)
    this.timer.unref?.()
  }

  offline(): void {
    if (this.stopped || this.running) return
    this.cancel()
    const base = Math.min(60_000, this.initialMs * 2 ** Math.min(this.failures++, 16))
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.reconnect()
    }, retryDelay(base))
    this.timer.unref?.()
  }

  probe(reason: 'network-change' | 'wake' | 'idle'): void {
    if (this.stopped || this.running) return
    this.cancel()
    this.tunnel.checkNetwork(reason)
    if (this.tunnel.connected) this.online()
    else void this.reconnect()
  }

  private async reconnect(): Promise<void> {
    if (this.stopped || this.running) return
    this.running = true
    try {
      await this.tunnel.connect()
      if (this.stopped) return
      this.online()
      this.update('online')
    } catch (error) {
      if (this.stopped) return
      const revoked = error instanceof RelayError && error.denied
      this.running = false
      if (revoked) this.stop()
      else this.offline()
      this.update(revoked ? 'revoked' : 'offline', error instanceof Error ? error.message : String(error))
    } finally {
      this.running = false
    }
  }
}
