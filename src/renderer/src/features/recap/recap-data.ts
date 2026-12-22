import type { YearMaterial, YearRecap } from '../../../../shared/year-recap'

export interface RecapData {
  recap: YearRecap
  material: YearMaterial
  memory: string[]
}

const NO_MATERIAL: YearMaterial = { quotes: [], moments: { first: null, busiest: null, latest: null }, sessions: [], projects: [], models: [] }
const MEMORY_LIMIT = 40

async function readMemory(): Promise<string[]> {
  const view = await window.yan.projectMemory()
  if (!view.enabled) return []
  return view.items.filter((item) => item.kind === 'preference' || item.kind === 'correction' || item.kind === 'note').slice(0, MEMORY_LIMIT).map((item) => item.text)
}

// 素材或记忆读不出时照样能看年度，只是信会写得平一些
export async function loadRecapData(year: number): Promise<RecapData | null> {
  const recap = await window.yan.yearRecap(year)
  if (!recap) return null
  const [material, memory] = await Promise.all([window.yan.yearMaterial(year).catch(() => null), readMemory().catch(() => [])])
  return { recap, material: material ?? NO_MATERIAL, memory }
}
