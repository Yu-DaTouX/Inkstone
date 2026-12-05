import type { CustomProviderModel, DiscoveredModel, ModelCost, PiModelCatalog } from '../../src/shared/custom-provider'

export function hasExecutablePrefix(value: string): boolean
export function readModelCost(value: unknown): ModelCost | undefined
export function cleanModelCost(value: unknown): ModelCost | undefined
export function catalogKey(id: string): string
export function parseModelEntries(json: unknown): DiscoveredModel[]
export function describeDiscoveredModels(
  found: DiscoveredModel[], provider: { api: string; baseUrl: string }, catalog: PiModelCatalog
): CustomProviderModel[]
