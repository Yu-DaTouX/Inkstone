import { describeEntry, type NativeTreeEntry, type NativeTreeNode } from '../../../../shared/native-session'
import { useStore } from '../../state/store'
import { composerDraftKey } from '../../state/composer-recovery'
import { uiText } from '../../i18n/ui-text'
import { attachMessageImages, type MessageImages } from '../../state/message-images'
import { activateWorkspaceOwner, captureActivationTarget } from '../workbench/activation'
import { sameViewPath, sessionViewIdentity, viewMatchesProjectedSession } from './view-state'
import { loadPagerTree, navigatePagerBranch, type BranchPagerRequest } from './branch-pager-model'

function bridge(): BranchPagerRequest | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { yan?: { nativeSession?: BranchPagerRequest } }).yan?.nativeSession
}

export interface ConversationRewind {
  sessionId: string
  entryId: string
  targetLeaf: string | null
  previousLeaf: string
}

type Failed = { ok: false; error: string }

function stale(): Failed {
  return { ok: false, error: uiText('state.error.branchStale') }
}

function activeSession(sessionId: string): boolean {
  const state = useStore.getState()
  return state.session?.sessionId === sessionId && !state.pendingActivation && (!state.peekedSessionId || state.peekedSessionId === sessionId)
}

// 分页展示有深度上限；回退必须能沿长会话的完整父链校验目标。
function entriesById(tree: NativeTreeNode[]): Map<string, NativeTreeEntry> {
  const entries = new Map<string, NativeTreeEntry>()
  const stack = [...tree]
  while (stack.length) {
    const node = stack.pop()!
    if (entries.has(node.entry.id)) continue
    entries.set(node.entry.id, node.entry)
    for (const child of node.children) stack.push(child)
  }
  return entries
}

function canJumpExactly(entry: NativeTreeEntry | undefined): boolean {
  // pi 跳到用户消息或 custom_message 会落在父节点。custom（含分支标记）则直接落在自身。
  if (!entry || entry.type === 'custom_message') return false
  const { kind } = describeEntry(entry)
  return kind !== 'user' && kind !== 'unknown'
}

export async function prepareConversationRewind(entryId: string): Promise<{ ok: true; plan: ConversationRewind } | Failed> {
  const request = bridge()
  if (!request) return { ok: false, error: uiText('state.error.nativeBridgeMissing') }
  const store = useStore.getState()
  const sessionId = store.pendingActivation?.sessionId ?? store.peekedSessionId ?? store.session?.sessionId
  if (!sessionId || (store.pendingActivation && !(await store.ensureActivated()))) return stale()
  if (!activeSession(sessionId)) return stale()
  const tree = await loadPagerTree(request, sessionId, uiText('state.error.sessionTreeFailed'))
  if (!tree.ok) return tree
  if (!activeSession(sessionId) || !tree.leafId) return stale()
  const entries = entriesById(tree.tree)
  const target = entries.get(entryId)
  if (!target || describeEntry(target).kind !== 'user' || !canJumpExactly(entries.get(tree.leafId))) return stale()
  if (target.parentId !== null && !entries.has(target.parentId)) return stale()
  let cursor: string | null = tree.leafId
  for (let remaining = entries.size; cursor && remaining > 0; remaining--) {
    if (cursor === entryId) return { ok: true, plan: { sessionId, entryId, targetLeaf: target.parentId, previousLeaf: tree.leafId } }
    cursor = entries.get(cursor)?.parentId ?? null
  }
  return stale()
}

async function navigate(sessionId: string, entryId: string, expectedLeaf: string | null): Promise<{ ok: boolean; error?: string }> {
  const request = bridge()
  if (!request || !activeSession(sessionId)) return stale()
  const moved = await navigatePagerBranch(request, sessionId, entryId, uiText('state.error.branchSwitchFailed'), expectedLeaf)
  if (moved.ok) await useStore.getState().refreshSessions()
  return activeSession(sessionId) ? moved : stale()
}

export function moveConversationBefore(plan: ConversationRewind): Promise<{ ok: boolean; error?: string }> {
  return navigate(plan.sessionId, plan.entryId, plan.targetLeaf)
}

export async function returnConversationTo(plan: ConversationRewind): Promise<{ ok: boolean; error?: string }> {
  const request = bridge()
  const { sessionId, previousLeaf, targetLeaf } = plan
  if (!request || !activeSession(sessionId)) return stale()
  const tree = await loadPagerTree(request, sessionId, uiText('state.error.sessionTreeFailed'))
  if (!tree.ok) return tree
  const entries = entriesById(tree.tree)
  const leaf = tree.leafId ? entries.get(tree.leafId) : undefined
  // 导航回执是逻辑叶子；重新读树时，末端可能已经是它的持久化标记。
  const marker = leaf?.type === 'custom' && leaf.customType === 'inkstone.branch-selection' && leaf.parentId === targetLeaf
  if ((!marker && tree.leafId !== targetLeaf) || !canJumpExactly(entries.get(previousLeaf))) return stale()
  return navigate(sessionId, previousLeaf, previousLeaf)
}

const SESSION_READY_MS = 15_000

/** 切过去的会话可能只换了画面，主进程激活的还是上一个：不先激活，存档会去错会话里找 */
export function needsActivation(owner: string | null): boolean {
  return !owner || !!useStore.getState().pendingActivation
}

/** 刚打开的旧会话只是看记录，后台还没启动；先启动并刷新存档，弹窗才不会自己关掉，也不会漏掉可回退的文件 */
export async function activateForRewind(): Promise<string | null> {
  const view = sessionViewIdentity(useStore.getState())
  if (!(await activateWorkspaceOwner(captureActivationTarget()))) return null
  const ready = (): boolean => viewMatchesProjectedSession(view, useStore.getState().session)
  // 激活完成会清掉 peeked 标记，所以按会话身份判断有没有切走
  const moved = (): boolean => {
    const now = sessionViewIdentity(useStore.getState())
    return !!now.key && now.sessionId !== view.sessionId && !sameViewPath(now.sessionFile, view.sessionFile)
  }
  if (!ready()) {
    await new Promise<void>((resolve) => {
      const done = (): void => { window.clearTimeout(timer); unsubscribe(); resolve() }
      const timer = window.setTimeout(done, SESSION_READY_MS)
      const unsubscribe = useStore.subscribe(() => { if (ready() || moved()) done() })
    })
  }
  if (moved()) return null
  if (!ready()) {
    useStore.getState().notify('error', uiText('state.error.sessionNotActivated'))
    return null
  }
  const session = useStore.getState().session
  const owner = session?.conversationId ?? session?.sessionId
  if (!session || !owner) return null
  await useStore.getState().refreshCheckpoints({ sessionId: owner, sessionFile: session.conversationFile ?? session.sessionFile })
  return moved() ? null : owner
}

/** 把这句放回输入框；撤销后又回来一次时输入框里已经有了，不再重复放 */
export function returnTextToComposer(original: string, images: MessageImages = []): void {
  const text = images.length ? attachMessageImages(images, original) : original
  if (!text) return
  const state = useStore.getState()
  const key = composerDraftKey(state)
  const draft = key ? state.sessionRuntimes[key]?.draft ?? '' : ''
  if (draft.includes(text)) return
  state.insertIntoComposer(text)
}
