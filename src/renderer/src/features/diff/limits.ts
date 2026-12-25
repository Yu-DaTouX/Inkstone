import { formatBytes as formatBytesBase } from '../../lib/format'

export const DIFF_LIMITS = {
  maxBytes: 1_500_000,
  hardMaxBytes: 12_000_000
} as const

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

const BINARY_RE = /(^|\n)(Binary files .+? differ|GIT binary patch)\s*(\n|$)/

export function isBinaryPatch(patch: string): boolean {
  return BINARY_RE.test(patch)
}

export const formatBytes = (bytes: number): string => formatBytesBase(bytes, { fixedKb: true })
