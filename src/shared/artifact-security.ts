export const ARTIFACT_IFRAME_SANDBOX = 'allow-scripts'

const SANDBOXED_MEDIA_TYPES = ['text/html', 'application/xhtml+xml', 'image/svg+xml']

export function isSafeArtifactId(artifactId: string): boolean {
  return /^[A-Za-z0-9._-]{1,200}$/.test(artifactId) && artifactId !== '.' && !artifactId.includes('..')
}

export function isActiveDocumentMediaType(mediaType: string | undefined): boolean {
  const normalized = (mediaType ?? '').split(';', 1)[0].trim().toLowerCase()
  return SANDBOXED_MEDIA_TYPES.includes(normalized)
}

/**
 * 远程成果响应的纵深安全头：
 * - 所有成果强制 nosniff
 * - HTML / SVG 等可执行文档附加严格 CSP sandbox，避免同源访问与外联数据外泄
 */
export function artifactResponseSecurityHeaders(mediaType: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer'
  }
  if (isActiveDocumentMediaType(mediaType)) {
    headers['content-security-policy'] =
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-ancestors 'none'"
  }
  return headers
}

/**
 * Android WebView / 隔离预览允许的子资源 URL：
 * 仅允许 about:blank 与内联 data:（不含 data:text/html 顶层跳转），
 * 拒绝 file://、content://、http(s)://、ws(s):// 及任何相对遍历路径。
 */
export function isAllowedArtifactSubresourceUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  const lower = trimmed.toLowerCase()
  if (lower === 'about:blank') return true
  if (lower.startsWith('data:')) {
    return !lower.startsWith('data:text/html') && !lower.startsWith('data:application/xhtml')
  }
  return false
}
