import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildArtifactThree } from '../vendor-three.mjs'

export async function withArtifactLibraryFixture(root, run) {
  const resourcesPath = join(root, 'resources')
  const vendor = join(resourcesPath, 'yan-skills', 'artifact', 'vendor')
  const code = await buildArtifactThree()
  await mkdir(vendor, { recursive: true })
  await writeFile(join(vendor, 'three.min.js'), code)
  const original = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resourcesPath })
  try {
    return await run(code)
  } finally {
    if (original) Object.defineProperty(process, 'resourcesPath', original)
    else delete process.resourcesPath
  }
}

export const NO_PROVIDERS = { codex: false, openai: false, compatible: false, google: false, doubao: false, local: null }

export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('test-png-body')])

export function credentials(secrets = {}, codex = null) {
  return {
    hasCodex: async () => !!codex,
    codex: async () => codex,
    secret: async (provider) => secrets[provider]
  }
}

export async function withFetch(routes, fn) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url)
    calls.push({ url: href, init, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
    const route = routes.find(([part]) => href.includes(part))
    if (!route) throw new Error(`unexpected request ${href}`)
    return route[1](href, init)
  }
  try {
    return { calls, result: await fn() }
  } finally {
    globalThis.fetch = original
  }
}
