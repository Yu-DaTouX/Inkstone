import { readStrictJson, validatePersistedDocument } from '../persisted-document'
import { join } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { YAN_DIR } from '../paths'
import { normalizeMarketSourcesConfig, type MarketSourcesConfig } from '../../shared/market'

export function marketSourcesPath(dataDir = YAN_DIR): string {
  return join(dataDir, 'market-sources.json')
}

export async function readMarketSourcesConfig(dataDir = YAN_DIR): Promise<MarketSourcesConfig> {
  const file = marketSourcesPath(dataDir)
  return readStrictJson(file, (value) => {
    const raw = validatePersistedDocument(value, {})
    for (const key of ['enableOfficial', 'enableMcpRegistry', 'enableGithubSkills', 'enableNpmPi', 'enableSkillDirectory']) {
      if (raw[key] !== undefined && typeof raw[key] !== 'boolean') throw new TypeError(file)
    }
    return normalizeMarketSourcesConfig(raw)
  }, () => normalizeMarketSourcesConfig(null))
}

export async function saveMarketSourcesConfig(input: unknown, dataDir = YAN_DIR): Promise<MarketSourcesConfig> {
  const normalized = normalizeMarketSourcesConfig(input)
  await atomicWriteFile(marketSourcesPath(dataDir), `${JSON.stringify(normalized, null, 2)}\n`)
  return normalized
}
