import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { redactSecretText } from '../shared/redact-diagnostic'
import { formatTraceSection } from '../shared/run-trace'
import { FEEDBACK_LOG_MAX_LINES, scrubUserText, type FeedbackLogPreview } from '../shared/telemetry'
import { appLogFile } from './app-log'
import { recentRunTraces } from './run-trace-store'

const TAIL_BYTES = 96 * 1024

function tail(path: string, bytes: number): string {
  let fd: number | undefined
  try {
    const size = statSync(path).size
    const length = Math.min(size, bytes)
    const buffer = Buffer.alloc(length)
    fd = openSync(path, 'r')
    readSync(fd, buffer, 0, length, size - length)
    const text = buffer.toString('utf8')
    // 从文件中间截起时第一行是半行，丢掉
    return length < size ? text.slice(text.indexOf('\n') + 1) : text
  } catch {
    return ''
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
}

function currentUser(): string {
  try {
    return userInfo().username
  } catch {
    return ''
  }
}

// 反馈附带的日志：今天（不够再补昨天）最后若干行，再遮一遍密钥、把主目录和用户名换掉，用户在发送前看到的就是这段原文
export function feedbackLogPreview(now = new Date(), home = homedir(), user = currentUser(), file = appLogFile): FeedbackLogPreview {
  const today = now.toISOString().slice(0, 10)
  let lines = tail(file(today), TAIL_BYTES).split('\n').filter(Boolean)
  if (lines.length < FEEDBACK_LOG_MAX_LINES) {
    const earlier = tail(file(dayBefore(today)), TAIL_BYTES).split('\n').filter(Boolean)
    lines = [...earlier, ...lines]
  }
  lines = lines.slice(-FEEDBACK_LOG_MAX_LINES)
  const baseText = scrubUserText(redactSecretText(lines.join('\n')), home, user)
  const traceBlock = formatTraceSection(recentRunTraces(10))
  const text = traceBlock ? (baseText ? `${baseText}\n\n${traceBlock}` : traceBlock) : baseText
  return { text, lines: lines.length }
}
