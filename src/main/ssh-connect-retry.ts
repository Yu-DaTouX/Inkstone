import { setTimeout as delay } from 'node:timers/promises'
import { linuxSshOptions } from './remote-targets'

export const operationSshOptions = [...linuxSshOptions, 'PermitLocalCommand=no', 'ConnectionAttempts=1', 'ServerAliveInterval=15', 'ServerAliveCountMax=3']

class ConnectFailure extends Error {}

// Match the complete diagnostic, never a translated message, stderr tail or
// command output. Both bootstraps flush stdout before running any operation.
const connectFailure = /^ssh: connect to host \S+ port \d+: (Connection timed out|Connection refused|Network is unreachable|No route to host)\r?\n?$/

export function sshExitError(message: string, code: number | null, killed: boolean, overflow: boolean, stdoutBytes: number, stderr: string | undefined) {
  const cause = code === 255 && !killed && !overflow && !stdoutBytes && stderr ? connectFailure.exec(stderr)?.[1] : undefined
  return Object.assign(cause ? new ConnectFailure(message) : new Error(message), {
    timedOut: (killed && !overflow) || cause === 'Connection timed out'
  })
}

export async function withSshConnectRetry<T>(timeout: number, signal: AbortSignal | undefined, attempt: (remaining: number) => Promise<T>, beforeRetry?: () => Promise<void>): Promise<T> {
  const deadline = performance.now() + timeout
  let remaining = timeout
  for (let retry = 0; ; retry++) {
    signal?.throwIfAborted()
    try {
      return await attempt(remaining)
    } catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof ConnectFailure) || retry >= 2) throw error
      const pause = 200 * 2 ** retry
      if (deadline - performance.now() <= pause) throw error
      await delay(pause, undefined, { signal })
      signal?.throwIfAborted()
      await beforeRetry?.()
      remaining = Math.floor(deadline - performance.now())
      if (remaining <= 0) throw error
    }
  }
}
