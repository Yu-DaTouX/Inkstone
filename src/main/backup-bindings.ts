import { codexNumber } from '../shared/codex-provider'
import { isSafeSessionId } from './session-id'

export const BINDINGS_PATH = 'yan/codex-bindings.json'

// Never copy the source verbatim: future account fields must not enter a plain backup.
// Slot order (including removed accounts) also identifies badges and must survive a round trip.
export function backupBindings(text: string, copiedSessions?: ReadonlySet<string>): string {
  const index = JSON.parse(text)
  const invalid = new Error('Invalid ChatGPT account bindings')
  if (!Array.isArray(index?.slots) || !index.sessions || typeof index.sessions !== 'object' || Array.isArray(index.sessions)) throw invalid
  const ids = new Set<string>()
  const slots = index.slots.map((slot: { id: string; digest: string }, i: number) => {
    if (codexNumber(slot?.id) !== i + 1 || typeof slot.digest !== 'string' || !/^[a-f0-9]{64}$/.test(slot.digest)) throw invalid
    ids.add(slot.id)
    return { id: slot.id, digest: slot.digest }
  })
  for (const [session, id] of Object.entries(index.sessions)) {
    if (!isSafeSessionId(session) || session === '__proto__' || typeof id !== 'string' || !ids.has(id)) throw invalid
    if (copiedSessions && !copiedSessions.has(session)) delete index.sessions[session]
  }
  return JSON.stringify({ slots, sessions: index.sessions }) + '\n'
}
