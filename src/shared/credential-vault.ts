export const CREDENTIAL_VAULT_ERROR = 'CredentialVaultError'

// 便携版密码：已设 / 首启选了先不设 / 启动参数强制明文；安装版为 not-portable
export type PortablePasswordState = 'not-portable' | 'set' | 'skipped' | 'forced-plaintext'

export function credentialVaultMessage(error: unknown): string | null {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const marker = `${CREDENTIAL_VAULT_ERROR}: `
  const at = text.indexOf(marker)
  return at < 0 ? null : text.slice(at + marker.length).trim() || null
}
