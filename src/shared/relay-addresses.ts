export function validRelayUrl(url: string): boolean {
  return /^(https?|wss?):\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/.test(url)
}

export function relayAddressKey(url: string): string {
  const base = url.trim().replace(/\/+$/, '').replace(/^http(s?):\/\//, 'ws$1://')
  try { return new URL(base).href.replace(/\/+$/, '') } catch { return base }
}

export function relayBackups(primary: string, raw: unknown): string[] {
  const seen = new Set([relayAddressKey(primary)])
  const backups: string[] = []
  if (!Array.isArray(raw)) return backups
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const url = value.trim().slice(0, 300)
    if (!validRelayUrl(url)) continue
    const key = relayAddressKey(url)
    if (seen.has(key)) continue
    seen.add(key)
    backups.push(url)
    if (backups.length === 3) break
  }
  return backups
}
