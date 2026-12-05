import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inlineArtifactLibs, type ArtifactLibName } from '../shared/html-artifact-libs'

const LIB_FILES: Record<ArtifactLibName, string> = { three: 'three.min.js' }
const loaded = new Map<ArtifactLibName, string | null>()

function libraryPath(name: ArtifactLibName): string | undefined {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const file = LIB_FILES[name]
  return [
    process.resourcesPath ? join(process.resourcesPath, 'yan-skills', 'artifact', 'vendor', file) : '',
    join(here, 'artifact-libs', file),
    join(here, '..', 'artifact-libs', file),
    join(process.cwd(), 'out', 'main', 'artifact-libs', file)
  ].find((path) => path && existsSync(path))
}

function readArtifactLib(name: ArtifactLibName): string | null {
  if (!loaded.has(name)) {
    const path = libraryPath(name)
    let code: string | null = null
    try {
      code = path ? readFileSync(path, 'utf8') : null
    } catch {
      code = null
    }
    loaded.set(name, code)
  }
  return loaded.get(name) ?? null
}

export function withBundledLibs(html: string): string {
  return inlineArtifactLibs(html, readArtifactLib)
}
