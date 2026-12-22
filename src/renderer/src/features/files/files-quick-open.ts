const FILES_QUICK_OPEN_ATTR = 'data-files-quickopen'

export function filesClaimsQuickOpen(): boolean {
  if (typeof document === 'undefined') return false
  const active = document.activeElement
  return !!active && !!active.closest(`[${FILES_QUICK_OPEN_ATTR}]`)
}
