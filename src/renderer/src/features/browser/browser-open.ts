import type { BrowserState } from '../../../../shared/ipc'

export type BrowserOpenBlockedReason = 'foreign-owner' | 'opening-elsewhere'

export interface BrowserOpenTarget {
  key: string
  takeover?: boolean
}

export interface BrowserOpenPorts {
  open: (url?: string) => Promise<BrowserState>
  currentOwnerKey: () => string
  /** 这次打开属于哪一份浏览器：每个会话各有一份，可以同时开着 */
  resourceKey?: () => string
  resourceOwner: (resource: string) => string | undefined
  claimResource: (owner: string, resource: string) => string
  releaseResource: (resource: string) => void
  isBrowserOpen: () => boolean
  setBrowserState: (state: BrowserState) => void
  reveal: () => void
  blocked: (reason: BrowserOpenBlockedReason) => void
  failed: (message: string) => void
}

export interface BrowserOpenInput {
  owner: string
  url?: string
  guard: boolean
  takeover?: boolean
}

export class BrowserOpener {
  private generation = 0
  private readonly pending = new Map<number, { owner: string; resource: string }>()
  private readonly latest = new Map<string, { generation: number; key: string }>()

  constructor(private readonly ports: BrowserOpenPorts) {}

  async open(input: BrowserOpenInput): Promise<void> {
    const { owner, url, guard, takeover } = input
    const resource = this.ports.resourceKey?.() ?? ''
    if (guard && [...this.pending.values()].some((item) => item.resource === resource && item.owner !== owner)) {
      this.ports.blocked('opening-elsewhere')
      return
    }
    const previousOwner = this.ports.resourceOwner(resource)
    const held = this.ports.claimResource(owner, resource)

    if (guard && held !== owner && !takeover) {
      this.ports.blocked(this.ports.isBrowserOpen() ? 'foreign-owner' : 'opening-elsewhere')
      return
    }

    const generation = guard ? ++this.generation : 0
    if (guard) {
      this.latest.set(resource, { generation, key: owner })
      this.pending.set(generation, { owner, resource })
    }

    try {
      const state = await this.ports.open(url)
      if (guard && !this.isCurrent(generation, owner, resource)) return
      if (takeover && this.ports.currentOwnerKey() === owner && this.ports.resourceOwner(resource) !== owner) {
        this.ports.releaseResource(resource)
        this.ports.claimResource(owner, resource)
      }
      this.ports.setBrowserState(state)
      if (guard && this.ports.currentOwnerKey() !== owner) return
      this.ports.reveal()
    } catch (error) {
      const claimFresh = previousOwner === undefined && !this.ports.isBrowserOpen() && this.ports.resourceOwner(resource) === owner
      if (claimFresh && (!guard || this.isCurrent(generation, owner, resource))) this.ports.releaseResource(resource)
      if (!guard || this.isCurrent(generation, owner, resource)) this.ports.failed(error instanceof Error ? error.message : String(error))
    } finally {
      if (guard) this.pending.delete(generation)
    }
  }

  private isCurrent(generation: number, key: string, resource: string): boolean {
    const latest = this.latest.get(resource)
    return latest !== undefined && latest.generation === generation && latest.key === key
  }
}
