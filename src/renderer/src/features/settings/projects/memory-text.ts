import { defineLabels } from '../../../i18n/define-labels'
import type { Lang } from '../../../i18n'

export type MemoryText = typeof ZH

const [ZH, EN] = defineLabels({
  sharing: ['跨会话记忆', 'Cross-chat memory'],
  sharingHint: ['从下一轮起，项目内的 pi 会话可以读写笔记、复用压缩摘要。不扫描旧会话。关闭后保留已保存的记忆。', 'From the next turn, pi chats in this project can use notes and compaction summaries. No history backfill. Turning off keeps saved memories.'],
  model: ['空闲摘要模型', 'Idle summary model'],
  modelHint: ['空闲 50 分钟后，未总结的片段会发给所选模型。每项目每天最多 12 次（UTC），切换模型会清空待处理任务。', 'After 50 idle minutes, unsummarized excerpts go to this model. Up to 12 calls per project per UTC day. Changing models clears pending jobs.'],
  off: ['关闭 · 不额外调用模型', 'Off · no extra requests'],
  calls: ['今日调用', 'Calls today'],
  pending: ['待处理', 'Pending'],
  failed: ['失败', 'Failed'],
  refresh: ['刷新', 'Refresh'],
  loading: ['正在读取记忆…', 'Loading memories…'],
  unavailable: ['无法读取记忆，请刷新重试。', 'Memory unavailable. Refresh and retry.'],
  changed: ['未能保存。请检查内容是否含敏感信息，或刷新后重试。', 'Could not save. Check for sensitive content or refresh and try again.'],
  duplicate: ['已有同名笔记，请换一个标题。', 'A note with this title already exists. Choose another title.'],
  conflict: ['这条记忆已变化。请复制需要保留的修改，取消编辑后再刷新。', 'This memory changed. Copy your edits, cancel editing and refresh.'],
  readonly: ['当前为只读模式，无法修改记忆。', 'Memories are read-only in this mode.'],
  archived: ['此项目已归档，取消归档后可修改记忆。', 'Unarchive this project to make changes.'],
  library: ['已保存的记忆', 'Saved memories'],
  empty: ['这个项目还没有记忆', 'No memories in this project yet'],
  emptyOff: ['开启跨会话记忆后，模型保存的笔记和摘要会列在这里。', 'Turn on cross-chat memory to see notes and summaries here.'],
  emptyOn: ['模型写入笔记或生成可复用的摘要后，就能在这里查看和编辑。', 'Notes and eligible summaries will appear here for review and editing.'],
  search: ['搜索标题、正文、关键词或会话', 'Search titles, content, keywords or chats'],
  filter: ['记忆类型', 'Memory type'],
  all: ['全部类型', 'All types'],
  note: ['笔记', 'Note'],
  episode: ['空闲摘要', 'Idle summary'],
  checkpoint: ['压缩摘要', 'Compaction summary'],
  noMatch: ['没有找到匹配的记忆', 'No matching memories'],
  reset: ['清除筛选', 'Clear filters'],
  source: ['来源会话', 'Source chat'],
  entry: ['消息位置', 'Entry'],
  generatedBy: ['摘要模型', 'Summary model'],
  evidence: ['召回时附带的用户原话', 'User statements included on recall'],
  evidenceError: ['无法核对来源，请刷新后重试。', 'Could not verify the source. Refresh and retry.'],
  edited: ['已修订', 'Edited'],
  locked: ['已锁定', 'Locked'],
  lock: ['锁定', 'Lock'],
  unlock: ['解锁', 'Unlock'],
  edit: ['编辑', 'Edit'],
  title: ['标题', 'Title'],
  content: ['正文', 'Content'],
  keywords: ['关键词', 'Keywords'],
  keywordHint: ['每行一个，最多 8 个，每个最多 96 字', 'One per line, up to 8, max 96 characters each'],
  lockHint: ['锁定后，模型可以读取，但不能改写或遗忘这条笔记。', 'Models can read a locked note but cannot change or forget it.'],
  episodeHint: ['只修改记忆副本，不改原会话。改写正文后，召回时不再附带原话。', 'Only the memory copy changes. Editing the content removes attached quotes from future recall.'],
  checkpointHint: ['只修改记忆副本，不改原会话。此会话下次生成可用的压缩摘要时会替换这条记忆。', 'This changes the memory copy, not the chat. The next eligible compaction in this chat will replace it.'],
  save: ['保存', 'Save'],
  saveLock: ['保存并锁定', 'Save and lock'],
  cancel: ['取消', 'Cancel'],
  forget: ['遗忘', 'Forget'],
  confirm: ['确认遗忘', 'Confirm removal'],
  forgetHint: ['同时移除来源会话的所有派生摘要，不删除原会话。', 'Also removes all derived summaries for the source chat. The chat itself is kept.']
})

export function memoryText(lang: Lang): MemoryText {
  return lang === 'en-US' ? EN : ZH
}
