import { resolve } from 'node:path'
import { isSecretFile } from '../../shared/redact-patch'

export function privateTransferFile(path: string): boolean {
  if (isSecretFile(path) || /(?:^|[\\/])\.inkstone-mcp[\\/]/i.test(path)) return true
  const home = process.env.INKSTONE_MCP_HOME?.trim()
  const connection = process.env.INKSTONE_MCP_CONNECTION?.trim()
  const normalize = (name: string) => resolve(name).replace(/\\/g, '/').toLowerCase()
  return !!((home && normalize(path).startsWith(normalize(home) + '/')) ||
    (connection && normalize(path) === normalize(connection)))
}
