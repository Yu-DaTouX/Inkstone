import { pick } from '../../shared/ui-lang'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  packageExecutionGrantCovers,
  validPackageExecutionGrant,
  type PackageExecutionGrant
} from '../../shared/package-authorization'
import { acquisitionRoot } from './acquisition-service'
import { atomicWriteFile } from '../atomic-write'

const writes = new Map<string, Promise<void>>()
const MAX_GRANTS = 1000
const MAX_STORE_BYTES = 512 * 1024

export class PackageAuthorizationService {
  private readonly file: string
  private readonly dir: string

  constructor(root: string) {
    this.dir = acquisitionRoot(root)
    this.file = join(this.dir, 'package-authorizations.json')
  }

  async list(): Promise<PackageExecutionGrant[]> {
    try {
      const info = await stat(this.file)
      if (info.size > MAX_STORE_BYTES) throw new Error(pick('本地包授权文件超过大小上限，拒绝读取 / 覆盖', 'The local package authorization file is over the size limit; not read or overwritten'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'))
    } catch (error) {
      throw new Error(pick(`本地包授权文件损坏，拒绝按空授权覆盖：${error instanceof Error ? error.message : String(error)}`, `The local package authorization file is damaged; not overwritten with an empty one: ${error instanceof Error ? error.message : String(error)}`))
    }
    const items = parsed && typeof parsed === 'object' ? (parsed as { items?: unknown }).items : null
    if (!Array.isArray(items)) throw new Error(pick('本地包授权文件结构无效，拒绝按空授权覆盖', 'The local package authorization file is malformed; not overwritten with an empty one'))
    return items
      .filter((item): item is PackageExecutionGrant => !!item && typeof item === 'object' && validPackageExecutionGrant(item as PackageExecutionGrant))
      .slice(-MAX_GRANTS)
  }

  async find(input: { candidateId: string; digest: string; projectId: string }): Promise<PackageExecutionGrant | null> {
    const grants = await this.list()
    return grants.find((grant) => packageExecutionGrantCovers(grant, input)) ?? null
  }

  async grant(input: {
    candidateId: string
    digest: string
    projectId: string
    allowLifecycleScripts: boolean
    at?: string
  }): Promise<PackageExecutionGrant> {
    return this.serialize(async () => {
    const grant: PackageExecutionGrant = {
      candidateId: input.candidateId,
      digest: input.digest,
      projectId: input.projectId,
      allowLifecycleScripts: input.allowLifecycleScripts,
      grantedAt: input.at ?? new Date().toISOString(),
      via: 'settings-ui'
    }
    if (!validPackageExecutionGrant(grant)) throw new Error(pick('本地包授权字段不合法', 'Invalid local package authorization fields'))
    const items = await this.list()
    const next = items.filter((item) => !(item.candidateId === grant.candidateId && item.digest === grant.digest && item.projectId === grant.projectId))
    next.push(grant)
    await mkdir(this.dir, { recursive: true })
    await atomicWriteFile(this.file, JSON.stringify({ version: 1, items: next.slice(-MAX_GRANTS) }, null, 2))
    return grant
    })
  }

  async revoke(input: { candidateId: string; digest: string; projectId: string }): Promise<boolean> {
    return this.serialize(async () => {
    const items = await this.list()
    const next = items.filter((item) => !(item.candidateId === input.candidateId && item.digest === input.digest && item.projectId === input.projectId))
    if (next.length === items.length) return false
    await mkdir(this.dir, { recursive: true })
    await atomicWriteFile(this.file, JSON.stringify({ version: 1, items: next }, null, 2))
    return true
    })
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const path = resolve(this.file)
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    const result = (writes.get(key) ?? Promise.resolve()).then(work)
    const done = (): void => {
      if (writes.get(key) === tail) writes.delete(key)
    }
    const tail = result.then(done, done)
    writes.set(key, tail)
    return result
  }
}
