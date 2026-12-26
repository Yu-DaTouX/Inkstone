import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { YAN_DIR } from '../paths'
import { normalizeMarketSourcesConfig, type MarketSourcesConfig } from '../../shared/market'

export function marketSourcesPath(dataDir = YAN_DIR): string {
  return join(dataDir, 'market-sources.json')
}

export async function readMarketSourcesConfig(dataDir = YAN_DIR): Promise<MarketSourcesConfig> {
  try {
    const raw = JSON.parse(await readFile(marketSourcesPath(dataDir), 'utf8')) as unknown
    return normalizeMarketSourcesConfig(raw)
  } catch {
    return normalizeMarketSourcesConfig(null)
  }
}

export async function saveMarketSourcesConfig(input: unknown, dataDir = YAN_DIR): Promise<MarketSourcesConfig> {
  const normalized = normalizeMarketSourcesConfig(input)
  await atomicWriteFile(marketSourcesPath(dataDir), `${JSON.stringify(normalized, null, 2)}\n`)
  return normalized
}
