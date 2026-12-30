/** 发送/提交进行中时暂存拖入的文件批次，等发送落定后再释放回输入条，避免丢弃或误塞进正在发送的那条消息。 */
export interface AttachmentHoldStash<T> {
  hold(item: T): number
  flush(): T[]
  count(): number
  clear(): void
}

export function createAttachmentHoldStash<T>(): AttachmentHoldStash<T> {
  const queue: T[] = []
  return {
    hold(item: T): number {
      queue.push(item)
      return queue.length
    },
    flush(): T[] {
      if (!queue.length) return []
      return queue.splice(0, queue.length)
    },
    count(): number {
      return queue.length
    },
    clear(): void {
      queue.length = 0
    }
  }
}
