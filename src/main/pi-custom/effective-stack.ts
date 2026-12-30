import { PI_AGENT_DIR } from '../paths'
import type { PiEffectiveStackSnapshot } from '../../shared/pi-custom'
import { listInheritedInstructions, listInstructionLayers } from './instructions'
import { listLocalExtensions } from './local-assets'

export interface EffectiveStackDeps {
  agentDir?: string
  cwd: string
  projectTrusted: boolean
  skippedExtensions?: () => Array<{ path: string; reason: string }>
}

export async function buildEffectiveStackSnapshot(deps: EffectiveStackDeps): Promise<PiEffectiveStackSnapshot> {
  const agentDir = deps.agentDir ?? PI_AGENT_DIR
  const cwd = deps.cwd.trim()
  const [instructions, inheritedInstructions, localExtensions] = await Promise.all([
    listInstructionLayers(cwd, agentDir, deps.projectTrusted),
    listInheritedInstructions(cwd, agentDir),
    listLocalExtensions(cwd, agentDir)
  ])
  return {
    ok: true,
    agentDir,
    cwd,
    projectTrusted: deps.projectTrusted,
    instructions,
    inheritedInstructions,
    localExtensions,
    skippedExtensions: deps.skippedExtensions?.() ?? []
  }
}
