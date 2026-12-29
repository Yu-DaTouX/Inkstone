export interface CapabilityRequestIdentity {
  runnerId: string | null
  sessionId?: string
  generation?: number
}

function isStableSessionId(sessionId: string | undefined): sessionId is string {
  return !!sessionId && !sessionId.startsWith('pending:')
}

export function isCapabilityResponseStale(
  sent: CapabilityRequestIdentity,
  current: CapabilityRequestIdentity
): boolean {
  if (sent.runnerId) {
    if (current.runnerId !== sent.runnerId) return true
    if (
      sent.generation !== undefined &&
      current.generation !== undefined &&
      current.generation !== sent.generation
    ) {
      return true
    }
    if (
      isStableSessionId(sent.sessionId) &&
      isStableSessionId(current.sessionId) &&
      current.sessionId !== sent.sessionId
    ) {
      return true
    }
    return false
  }
  if (!sent.sessionId) return false
  return current.sessionId !== sent.sessionId
}
