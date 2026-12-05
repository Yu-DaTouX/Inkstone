import { writeFile } from 'node:fs/promises'
import { join, normalize, resolve } from 'node:path'
import { bundleRendererTest } from './test-bundle.mjs'
import { fillMissingExports } from './stub-exports.mjs'
import { JSX_SHIM } from './v3-test-renderer.mjs'

const STUB_EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js']

export const RENDERER_TEST_DEFINES = {
  'import.meta.env.DEV': 'false',
  'import.meta.env.PROD': 'true',
  'process.env.NODE_ENV': '"production"',
  requestAnimationFrame: 'globalThis.requestAnimationFrame',
  cancelAnimationFrame: 'globalThis.cancelAnimationFrame'
}

export async function writeRendererShims(directory, reactSource) {
  const react = join(directory, 'react-shim.mjs')
  const jsx = join(directory, 'jsx-shim.mjs')
  await Promise.all([writeFile(react, reactSource), writeFile(jsx, JSX_SHIM)])
  return { react, jsx }
}

export function rendererStubPlugin({ name, root, paths, packages = {}, packageAliases = [], shims, patch, fill = true }) {
  const files = new Map(Object.entries(paths).map(([path, source]) => [normalize(resolve(root, path)), source]))
  return {
    name,
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path, importer, resolveDir }) => {
        if (shims && path === 'react') return { path: shims.react }
        if (shims && (path === 'react/jsx-runtime' || path === 'react/jsx-dev-runtime')) return { path: shims.jsx }
        const packageName = packageAliases.find(([pattern]) => pattern.test(path))?.[1] ?? path
        if (Object.hasOwn(packages, packageName)) return { path: packageName, namespace: 'renderer-package-stub' }
        if (!importer || !resolveDir) return undefined
        const base = resolve(resolveDir, path)
        for (const extension of STUB_EXTENSIONS) {
          const candidate = normalize(base + extension)
          if (files.has(candidate)) return { path: candidate, namespace: 'renderer-file-stub' }
        }
        return undefined
      })
      builder.onLoad({ filter: /.*/, namespace: 'renderer-package-stub' }, ({ path }) => ({ contents: packages[path], loader: 'js' }))
      builder.onLoad({ filter: /.*/, namespace: 'renderer-file-stub' }, ({ path }) => {
        const source = files.get(path)
        const patched = patch ? patch(path, source) : source
        return { contents: fill ? fillMissingExports(path, patched) : patched, loader: 'js' }
      })
    }
  }
}

export async function bundleRendererTestEntry(entry, contents, outfile, plugin, options = {}) {
  await writeFile(entry, contents)
  await bundleRendererTest({
    entryPoints: [entry], outfile,
    resolveExtensions: ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'],
    plugins: [plugin],
    ...options
  })
  return outfile
}
