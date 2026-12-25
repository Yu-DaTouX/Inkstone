import { useLayoutEffect } from 'react'
import { createAtom } from '../../lib/atom-store'

const claims = new Map<string, number>()
const version = createAtom(0)

function claimApprovalSlot(id: string): () => void {
  claims.set(id, (claims.get(id) ?? 0) + 1)
  version.set(version.get() + 1)
  return () => {
    const left = (claims.get(id) ?? 1) - 1
    if (left > 0) claims.set(id, left)
    else claims.delete(id)
    version.set(version.get() + 1)
  }
}

export function approvalSlotClaimed(id: string | null | undefined): boolean {
  return !!id && (claims.get(id) ?? 0) > 0
}

export const useApprovalSlotVersion = (): number => version.use()

export function useApprovalSlotClaimed(id: string | null | undefined): boolean {
  version.use()
  return approvalSlotClaimed(id)
}

export function useClaimApprovalSlot(id: string | null | undefined): void {
  useLayoutEffect(() => (id ? claimApprovalSlot(id) : undefined), [id])
}
