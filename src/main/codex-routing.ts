import type { AccountQuotaCard } from '../shared/account-quota'
import { CODEX, codexNumber } from '../shared/codex-provider'
import { blockedQuotaWindows } from '../shared/quota-resume'
import { accountQuotaReport, invalidateAccountQuotaReport } from './account-quota'
import { codexInstances } from './codex-accounts'
import { getSettings } from './settings'

// Compare the most constrained metered window; an unknown balance isn't spare capacity.
export function chooseCodexSlot(
  slots: ReadonlyMap<string, string>,
  cards: readonly AccountQuotaCard[],
  owner: string,
  exhausted: boolean,
  ownerKey = slots.get(owner)
): string | undefined {
  if (!ownerKey || slots.size < 2) return
  let best: string | undefined
  let remaining = 0
  for (const [slot, key] of slots) {
    if (exhausted && key === ownerKey) continue
    const card = cards.find((c) => c.key === key && c.provider === CODEX && c.source === 'yan' && c.switchable)
    const windows = card?.windows.filter((w) => !w.informational && w.total > 0 && Number.isFinite(w.used))
    if (!card || card.staleError || !windows?.length || (card.status !== 'ok' && card.status !== 'limited')) {
      if (!exhausted) return
      continue
    }
    if (card.status === 'limited' || blockedQuotaWindows(windows).length) continue
    const left = Math.min(...windows.map((w) => 1 - w.used / w.total))
    if (left > remaining || (key === ownerKey && left === remaining && left > 0)) {
      best = slot
      remaining = left
    }
  }
  return best
}

export async function routeCodex(owner: string, exhausted: boolean): Promise<string | undefined> {
  if (!codexNumber(owner) || !(await getSettings()).accountFailover) return
  const slots = await codexInstances()
  if (slots.size < 2) return
  const ownerKey = slots.get(owner) ?? (await codexInstances(undefined, { includeAliases: true })).get(owner)
  if (!ownerKey) return
  if (exhausted) invalidateAccountQuotaReport()
  return chooseCodexSlot(slots, (await accountQuotaReport()).cards, owner, exhausted, ownerKey)
}

export async function allocateCodex(parent?: string): Promise<string | undefined> {
  if (!parent) return
  const owner = parent.split('/')[0]
  const slot = await routeCodex(owner, false).catch(() => undefined)
  if (slot && slot !== owner) return slot + parent.slice(owner.length)
}
