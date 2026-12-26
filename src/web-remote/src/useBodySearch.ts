import { useEffect, useState } from 'react'
import type { SearchHit } from './api/client'

/** 标题在本机即时筛，正文交给电脑搜：停手 300ms 再发，结果回来时搜索词已变就丢弃。hits 为 null 是没搜成 */
export function useBodySearch(q: string, connectionId: string, onSearch?: (query: string) => Promise<{ hits?: SearchHit[] }>): { hits: SearchHit[]; note: string } {
  const [found, setFound] = useState<{ q: string; hits: SearchHit[] | null }>({ q: '', hits: [] })
  useEffect(() => {
    if (q.length < 2 || !onSearch) return undefined
    let current = true
    const timer = window.setTimeout(() => {
      onSearch(q).then(
        (res) => { if (current) setFound({ q, hits: res.hits ?? [] }) },
        () => { if (current) setFound({ q, hits: null }) }
      )
    }, 300)
    return () => { current = false; window.clearTimeout(timer) }
    // onSearch 每次渲染都是新函数，只跟着搜索词和当前电脑走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, connectionId])
  if (q.length < 2 || !onSearch) return { hits: [], note: '' }
  if (found.q !== q) return { hits: [], note: '正在搜索聊天正文…' }
  return { hits: found.hits ?? [], note: found.hits ? '' : '聊天正文没搜成，请检查连接后重试。' }
}
