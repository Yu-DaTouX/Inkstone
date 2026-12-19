import type { MainPush } from '../../../shared/ipc'

type Channel = MainPush['ch']
type Subscription = { channel: Channel | '*'; receive: (message: MainPush) => void }

// 每个 contextBridge 回调都会复制一份参数；只跨桥一次，订阅变更时才复制列表。
let subscriptions: Subscription[] = []
let detach: (() => void) | undefined

function dispatch(message: MainPush): void {
  for (const { channel, receive } of subscriptions) {
    if (channel !== '*' && channel !== message.ch) continue
    try {
      receive(message)
    } catch (error) {
      console.error('[push]', message.ch, error)
    }
  }
}

export function subscribePush<C extends Channel | '*'>(
  channel: C,
  receive: (message: C extends '*' ? MainPush : Extract<MainPush, { ch: C }>) => void
): () => void {
  const subscription = { channel, receive: receive as Subscription['receive'] }
  subscriptions = [...subscriptions, subscription]
  detach ??= window.yan.onPush(dispatch)
  return () => {
    subscriptions = subscriptions.filter((item) => item !== subscription)
    if (!subscriptions.length) {
      detach?.()
      detach = undefined
    }
  }
}
