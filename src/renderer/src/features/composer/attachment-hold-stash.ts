/**
 * 发送/提交进行中时暂存拖入的文件批次，等发送落定后再释放回输入条，避免丢弃或误塞进正在发送的那条消息。
 * 归属在拖入时定下：等待期间用户可能切到别的会话，释放时不能再看当前会话。
 */
export interface HeldAttachment<T, O> {
  item: T
  owner: O
}

export interface AttachmentHoldStash<T, O extends { draftKey: string }> {
  hold(item: T, owner: O): number
  /** 发送时会话搬进了新工作树：原会话名下的跟过去 */
  move(from: O, to: O): void
  flush(): HeldAttachment<T, O>[]
  count(): number
}

export function createAttachmentHoldStash<T, O extends { draftKey: string }>(): AttachmentHoldStash<T, O> {
  let queue: HeldAttachment<T, O>[] = []
  return {
    hold: (item, owner) => queue.push({ item, owner }),
    move(from, to) {
      queue = queue.map((held) => (held.owner.draftKey === from.draftKey ? { ...held, owner: to } : held))
    },
    flush() {
      const released = queue
      queue = []
      return released
    },
    count: () => queue.length
  }
}
