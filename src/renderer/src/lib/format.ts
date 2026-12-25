export function formatBytes(bytes: number, opts?: { fixedKb?: boolean; emptyInvalid?: boolean }): string {
  if (!Number.isFinite(bytes) || bytes < 0) return opts?.emptyInvalid ? '' : '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) {
    const decimals = opts?.fixedKb ? 1 : bytes < 10 * 1024 && opts?.emptyInvalid ? 1 : 0
    return `${(bytes / 1024).toFixed(decimals)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
