import type { ProjectRecord } from '../../../../../shared/ipc'

interface Origin {
  category: string
  sourceProjectId?: string
  sourceCwd: string
}
type Project = Pick<ProjectRecord, 'id' | 'cwd'>

/** Saving with this leaves the entry where it is, including when its project is archived or no longer registered. */
export const KEEP_PROJECT = 'keep'

export function projectOf<P extends Project>(origin: Origin, projects: readonly P[] | undefined): P | undefined {
  return projects?.find((p) => (origin.sourceProjectId ? p.id === origin.sourceProjectId : p.cwd === origin.sourceCwd))
}

/** The picker's starting value and the projects the entry could move to. */
export function projectChoices<P extends Project>(origin: Origin, active: readonly P[]): { initial: string; others: P[] } {
  const own = projectOf(origin, active)
  if (origin.category === 'project') return { initial: KEEP_PROJECT, others: active.filter((p) => p !== own) }
  return { initial: (own ?? active[0])?.id ?? KEEP_PROJECT, others: [...active] }
}
