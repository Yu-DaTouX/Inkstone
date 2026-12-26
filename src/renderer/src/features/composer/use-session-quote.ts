import { useEffect, type RefObject } from 'react'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { composerSubmitIdentity } from '../../state/composer-recovery'
import { SESSION_QUOTE_DROP_EVENT, type SessionDragItem } from '../sidebar/session-drag'

/** 把会话存成一份快照文件，作为附件加进当前草稿 */
export async function attachSessionQuote(item: Pick<SessionDragItem, 'path' | 'title'>, t: ReturnType<typeof useT>): Promise<void> {
  const store = useStore.getState()
  const identity = composerSubmitIdentity(store)
  try {
    const result = await window.yan.quoteSession(item.path, item.title)
    if (result.ok) await useStore.getState().addFileRefPaths([result.path], identity)
    else store.notify('error', t('composer.quoteFailed', { name: item.title }))
  } catch {
    store.notify('error', t('composer.quoteFailed', { name: item.title }))
  }
}

export function useSessionQuoteDrop(targetRef: RefObject<HTMLElement | null>): void {
  const t = useT()
  useEffect(() => {
    const target = targetRef.current
    if (!target) return undefined
    const onDrop = (event: Event): void => {
      const item = (event as CustomEvent<SessionDragItem>).detail
      if (item?.path) void attachSessionQuote(item, t)
    }
    target.addEventListener(SESSION_QUOTE_DROP_EVENT, onDrop)
    return () => target.removeEventListener(SESSION_QUOTE_DROP_EVENT, onDrop)
  }, [targetRef, t])
}
