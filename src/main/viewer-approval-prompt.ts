import { dialog, type BrowserWindow } from 'electron'
import { pick } from '../shared/ui-lang'
import { WATCH_APPROVAL_TIMEOUT_MS } from '../shared/session-watch'

// 有人凭共享链接第一次加入旁观时，在电脑上问一句；不点、关掉、超时都算拒绝
export async function askApproveViewer(win: BrowserWindow | null, request: { title: string; deviceName: string }, timeoutMs = WATCH_APPROVAL_TIMEOUT_MS): Promise<boolean> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  const title = request.title.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120) || pick('未命名会话', 'Untitled session')
  const options = {
    type: 'question' as const,
    title: pick('有人想旁观这个会话', 'Someone wants to watch this session'),
    message: pick(`「${request.deviceName}」想通过共享链接旁观「${title}」。`, `"${request.deviceName}" wants to watch "${title}" through your share link.`),
    detail: pick(
      `同意后对方能看到这个会话的对话内容，直到你移出对方或停止共享。不认识就点拒绝：拿到链接的人都能发起请求。${Math.round(timeoutMs / 1000)} 秒内不处理会自动拒绝。`,
      `If you allow it, they can read this session's conversation until you remove them or stop sharing. Decline if you don't recognise them: anyone with the link can ask. The request is declined automatically after ${Math.round(timeoutMs / 1000)} seconds.`
    ),
    buttons: [pick('允许旁观', 'Allow'), pick('拒绝', 'Decline')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    signal: abort.signal
  }
  try {
    if (win && !win.isDestroyed()) win.flashFrame(true)
    const answer = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    return !abort.signal.aborted && answer.response === 0
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    if (win && !win.isDestroyed()) win.flashFrame(false)
  }
}
