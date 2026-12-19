import { useStore } from '../../state/store'
import { composerDraftKey } from '../../state/composer-recovery'
import { uiText } from '../../i18n/ui-text'
import { loadPagerTree, navigatePagerBranch, type BranchPagerRequest } from './branch-pager-model'

function bridge(): BranchPagerRequest | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { yan?: { nativeSession?: BranchPagerRequest } }).yan?.nativeSession
}

export type ConversationMove = { ok: true; previousLeaf: string | null } | { ok: false; error: string }

/**
 * 把对话退回到某条用户消息之前：在会话树里跳到它（pi 会把末端移到它的上一条），原来的后续保留成另一个分支，
 * 消息旁的分支翻页能翻回去。记下原来的末端，撤销时跳回去。
 */
export async function moveConversationBefore(entryId: string): Promise<ConversationMove> {
  const request = bridge()
  if (!request) return { ok: false, error: uiText('state.error.nativeBridgeMissing') }
  const store = useStore.getState()
  if (store.pendingActivation && !(await store.ensureActivated())) return { ok: false, error: uiText('state.error.branchSwitchFailed') }
  const sessionId = useStore.getState().session?.sessionId
  if (!sessionId) return { ok: false, error: uiText('state.error.branchSwitchFailed') }
  const tree = await loadPagerTree(request, sessionId, uiText('state.error.sessionTreeFailed'))
  const previousLeaf = tree.ok ? tree.leafId : null
  const moved = await navigatePagerBranch(request, sessionId, entryId, uiText('state.error.branchSwitchFailed'))
  if (!moved.ok) return { ok: false, error: moved.error || uiText('state.error.branchSwitchFailed') }
  await useStore.getState().refreshSessions()
  return { ok: true, previousLeaf }
}

/** 撤销「回到这里」时把对话跳回原来的末端 */
export async function returnConversationTo(leafId: string): Promise<{ ok: boolean; error?: string }> {
  const request = bridge()
  const sessionId = useStore.getState().session?.sessionId
  if (!request || !sessionId) return { ok: false, error: uiText('state.error.branchSwitchFailed') }
  const moved = await navigatePagerBranch(request, sessionId, leafId, uiText('state.error.branchSwitchFailed'))
  if (moved.ok) await useStore.getState().refreshSessions()
  return moved
}

/** 把这句放回输入框；撤销后又回来一次时输入框里已经有了，不再重复放 */
export function returnTextToComposer(text: string): void {
  if (!text) return
  const state = useStore.getState()
  const key = composerDraftKey(state)
  const draft = key ? state.sessionRuntimes[key]?.draft ?? '' : ''
  if (draft.includes(text)) return
  state.insertIntoComposer(text)
}
