import type { Attachment } from '../../../../shared/ipc'
import type { Store } from '../../state/store'
import { useStore } from '../../state/store'
import { trimDraftAttachments, type DraftMap, readDrafts } from '../composer/draft-store'

const HOLD_POLL_MS = 20_000
// 填到一半的表单；设置页和提醒气泡也是 role=dialog，但开着不耽误重启
// 连点两次 × 时，「关闭时怎么做」会留在收进托盘的窗口里，不算
const FORM_DIALOG = '[data-slot="dialog-popup"]:not([data-testid="close-ask-dialog"]), [data-slot="alert-dialog-popup"]'

type HoldState = Pick<Store, 'quotaResume' | 'attachments' | 'sessionRuntimes'>

const incomplete = (attachments: readonly Attachment[]): boolean => trimDraftAttachments(attachments).length < attachments.length

// 自动更新重启会丢的东西：等额度续跑只在内存里，较大的图片草稿存不下
export function restartWouldLose(state: HoldState, saved: () => DraftMap = readDrafts): boolean {
  if (state.quotaResume || incomplete(state.attachments)) return true
  const drafts = Object.entries(state.sessionRuntimes).filter(([, runtime]) => runtime.draftAttachments?.length)
  if (!drafts.length) return false
  if (drafts.some(([, runtime]) => incomplete(runtime.draftAttachments))) return true
  // 单条放得下、总量超了时，旧草稿会被挤掉
  const stored = saved()
  return drafts.some(([key, runtime]) => (stored[key]?.attachments.length ?? 0) < runtime.draftAttachments.length)
}

export function watchUpdateHold(): () => void {
  let last: boolean | undefined
  const report = (): void => {
    const held = document.querySelector(FORM_DIALOG) !== null || restartWouldLose(useStore.getState())
    if (held === last) return
    last = held
    void window.yan.appUpdate.hold(held).catch(() => { last = undefined })
  }
  report()
  const timer = window.setInterval(report, HOLD_POLL_MS)
  const unsubscribe = useStore.subscribe((state, previous) => {
    if (state.quotaResume !== previous.quotaResume || state.attachments !== previous.attachments) report()
  })
  return () => {
    window.clearInterval(timer)
    unsubscribe()
  }
}
