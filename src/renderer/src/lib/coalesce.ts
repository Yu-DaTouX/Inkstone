// 短时间内的多次调用合成一次执行；执行中又被调用，结束后再补一次，保证读到的是最新数据
export function coalesce(run: () => Promise<void>, waitMs = 60): () => Promise<void> {
  let waiting: Promise<void> | null = null
  let running: Promise<void> | null = null

  const start = (): Promise<void> => {
    waiting ??= new Promise<void>((resolve) => {
      setTimeout(() => {
        waiting = null
        const prior = running ?? Promise.resolve()
        const mine: Promise<void> = prior.then(() => run()).catch(() => undefined).finally(() => {
          if (running === mine) running = null
        })
        running = mine
        resolve(mine)
      }, waitMs)
    })
    return waiting
  }

  return start
}
