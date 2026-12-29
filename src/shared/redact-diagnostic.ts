const DIAGNOSTIC_TEXT_MAX_CHARS = 120

const REDACT_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{6,}=*/gi,
  /\b(?:api[-_]?key|token|secret|password|authorization)\b\s*[=:]\s*\S+/gi
]

export function redactDiagnosticText(value: unknown, max = DIAGNOSTIC_TEXT_MAX_CHARS): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  let out = trimmed.replace(/\s+/g, ' ')
  for (const pattern of REDACT_PATTERNS) out = out.replace(pattern, '[redacted]')
  if (out.length <= max) return out
  return `${out.slice(0, max)}…(共${out.length}字)`
}

const SECRET_KEY_SHAPES: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxai-[A-Za-z0-9]{32,}/g
]

const SECRET_QUERY_PARAM = /([?&](?:[A-Za-z0-9]+[_.-])*(?:key|token|secret|password|passwd|signature|sig|credential)(?:[_.-][A-Za-z0-9]+)*=)[^&#\s"']+/gi

// 换行可能已折成空格或写成字面的 \n；没有 END 时只吃掉后面像密钥的部分，不误删正文
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|[A-Za-z0-9+/=\s\\:,-]*)/g

export function redactSecretText(text: string): string {
  let out = redactCredentialShapes(text.replace(PRIVATE_KEY_BLOCK, '[redacted]')).replace(SECRET_QUERY_PARAM, '$1[redacted]')
  for (const pattern of SECRET_KEY_SHAPES) out = out.replace(pattern, '[redacted]')
  return out
}

export function redactCredentialShapes(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]*@/gi, '$1[redacted]@')
    .replace(
      /([?&])(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|apikey|token|key|secret|password|passwd|credential|authorization|auth)=[^&\s"']+/gi,
      '$1[redacted]'
    )
    .replace(
      /(["']?\b(?:[a-z0-9]+[_-])*(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|access[_-]?key|authorization|auth|token|secret|password|passwd|credential)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*$|'(?:\\.|[^'\\])*$)/gi,
      '$1[redacted]'
    )
    .replace(/\b(?:Basic|Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '[redacted]')
    .replace(/\b(authorization\s*[:=]\s*)[^\s,;"']+/gi, '$1[redacted]')
    .replace(
      /(\b(?:[a-z0-9]+[_-])*(?:api[-_]?key|access[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|authorization|token|secret|password|passwd|credential)\b\s*[:=]\s*)[^\s,;"'&?]+/gi,
      '$1[redacted]'
    )
}
