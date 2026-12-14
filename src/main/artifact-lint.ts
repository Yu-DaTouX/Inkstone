export type ArtifactLintLevel = 'must' | 'should'

export interface ArtifactLintFinding {
  level: ArtifactLintLevel
  id: string
  message: string
  snippet?: string
}

const EXTERNAL_RESOURCE_RE =
  /<(?:img|script|link|source|video|audio|iframe)\b[^>]*\s(?:src|href|srcset|poster)\s*=\s*["']\s*(?:https?:)?\/\/[^"']+["']|url\(\s*["']?(?:https?:)?\/\/[^)"']+["']?\s*\)|@import\s+(?:url\()?\s*["']?(?:https?:)?\/\/[^;"')]+/i
const SNIPPET_MAX = 120

const clip = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > SNIPPET_MAX ? `${flat.slice(0, SNIPPET_MAX)}…` : flat
}

// 仅检查离线沙箱的硬边界（外部网络资源会被 CSP 拦截），不做审美或文案干预
export function lintArtifactHtml(rawHtml: string): ArtifactLintFinding[] {
  if (!rawHtml) return []
  const html = rawHtml.replace(/<!--[\s\S]*?-->/g, '').replace(/data:[^"')\s>]+/gi, 'data:')
  const external = EXTERNAL_RESOURCE_RE.exec(html)
  if (!external) return []
  return [
    {
      level: 'must',
      id: 'external-resource',
      message: '引用了网络上的图片、脚本、样式或字体：离线沙箱会拦截外部请求，需改用内联资源、data: URI、本地相对路径或系统字体。',
      snippet: clip(external[0])
    }
  ]
}

export function formatArtifactLint(findings: ArtifactLintFinding[]): string[] {
  return [...findings]
    .sort((a, b) => (a.level === b.level ? 0 : a.level === 'must' ? -1 : 1))
    .map((finding) => `[${finding.level === 'must' ? '必须改' : '建议改'}] ${finding.id}：${finding.message}${finding.snippet ? `（片段：${finding.snippet}）` : ''}`)
}
