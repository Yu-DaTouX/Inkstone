import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundleNeutralTest } from './test-bundle.mjs'

let cachedStoreUrl = null
let cachedStoreDir = null
let storeSeq = 0

export function installStoreDom(yanOverrides = {}, { docOverrides = {}, winOverrides = {} } = {}) {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  }
  const storage = new Map()
  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)) },
    removeItem: (k) => { storage.delete(String(k)) },
    clear: () => { storage.clear() },
    key: () => null,
    get length() { return storage.size }
  }
  const yan = typeof yanOverrides === 'function'
    ? new Proxy({}, { get: (_t, prop) => yanOverrides(prop) })
    : new Proxy({}, {
        get: (_t, prop) => (Object.hasOwn(yanOverrides, prop) ? yanOverrides[prop] : async () => undefined)
      })
  globalThis.localStorage = localStorage
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0 }
  globalThis.cancelAnimationFrame = () => {}
  globalThis.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    visibilityState: 'visible',
    hasFocus: () => true,
    querySelector: () => null,
    createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }),
    ...docOverrides
  }
  globalThis.window = {
    yan,
    localStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    location: { href: 'http://localhost/' },
    ...winOverrides
  }
  return {
    storage,
    yan,
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k]
        else globalThis[k] = v
      }
    }
  }
}

export async function loadRendererStore(yanOverrides = {}, options = {}) {
  const dom = installStoreDom(yanOverrides, options)
  if (!cachedStoreUrl) {
    cachedStoreDir = await mkdtemp(join(tmpdir(), 'inkstone-store-test-'))
    const outfile = join(cachedStoreDir, 'store.mjs')
    await bundleNeutralTest({
      entryPoints: [resolve('src/renderer/src/state/store.ts')],
      outfile,
      logLevel: 'silent',
      define: {
        'import.meta.env.DEV': 'false',
        'import.meta.env.PROD': 'true',
        requestAnimationFrame: 'globalThis.requestAnimationFrame',
        cancelAnimationFrame: 'globalThis.cancelAnimationFrame'
      }
    })
    cachedStoreUrl = pathToFileURL(outfile).href
    process.once('exit', () => {
      if (cachedStoreDir) rm(cachedStoreDir, { recursive: true, force: true }).catch(() => {})
    })
  }
  const mod = await import(`${cachedStoreUrl}?i=${++storeSeq}`)
  return {
    ...mod, ...dom,
    restore() {
      mod.discardPendingMessagePatches()
      dom.restore()
    }
  }
}
