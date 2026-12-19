export const CREDENTIAL_VAULT_ERROR = 'CredentialVaultError'

// pending：已设密码，但至少有一份凭据或密码锁尚未确认加密成功。
export type PortablePasswordState = 'not-portable' | 'set' | 'pending' | 'skipped' | 'forced-plaintext'

export function credentialVaultMessage(error: unknown): string | null {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const marker = `${CREDENTIAL_VAULT_ERROR}: `
  const at = text.indexOf(marker)
  return at < 0 ? null : text.slice(at + marker.length).trim() || null
}
