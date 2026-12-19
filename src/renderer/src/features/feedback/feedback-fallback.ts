// 反馈服务用不了时的两条出路：拼一段纯文本给用户复制，或带着标题和正文打开 GitHub 新 issue。
// 日志可能有几百行，URL 放不下，只放进剪贴板。

const URL_MESSAGE_MAX = 600
const TITLE_MAX = 60

export function feedbackPlainText(input: { message: string; contact?: string; env: string; logHeading: string; log?: string }): string {
  const parts = [input.message.trim(), '---', input.env]
  if (input.contact?.trim()) parts.push(input.contact.trim())
  if (input.log?.trim()) parts.push('', `${input.logHeading}:`, '```', input.log.trim(), '```')
  return parts.join('\n')
}

export function feedbackIssueUrl(repositoryUrl: string, message: string, env: string): string | null {
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repositoryUrl)) return null
  const trimmed = message.trim()
  const firstLine = trimmed.split('\n', 1)[0] ?? ''
  const title = Array.from(firstLine).length > TITLE_MAX ? `${Array.from(firstLine).slice(0, TITLE_MAX).join('')}…` : firstLine
  const chars = Array.from(trimmed)
  const body = `${chars.length > URL_MESSAGE_MAX ? `${chars.slice(0, URL_MESSAGE_MAX).join('')}…` : trimmed}\n\n---\n${env}\n`
  return `${repositoryUrl}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
}
