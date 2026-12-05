import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'

export function bundleTest(options) {
  return build({ bundle: true, platform: 'node', format: 'esm', ...options })
}

export function bundleTestInMemory(options) {
  return bundleTest({ write: false, logLevel: 'silent', ...options })
}

export function bundleNeutralTest(options) {
  return bundleTest({ platform: 'neutral', ...options })
}

export function bundleRendererTest(options) {
  return bundleNeutralTest({ logLevel: 'silent', jsx: 'automatic', loader: { '.css': 'empty' }, ...options })
}

export async function importTestBundle(options) {
  const result = await bundleTestInMemory(options)
  const encoded = Buffer.from(result.outputFiles[0].text).toString('base64')
  return import(`data:text/javascript;base64,${encoded}`)
}

export async function importTestOutput(options, bundle = bundleTest) {
  await bundle(options)
  return import(pathToFileURL(options.outfile).href)
}

export function importTestFile(entry, outfile) {
  return importTestOutput({ entryPoints: [entry], outfile, logLevel: 'silent' })
}
