module.exports = async function beforePack(context) {
  const { selectedPiRuntime } = await import('./lib/pi-runtime-location.mjs')
  const { join } = require('node:path')
  const { existsSync, lstatSync } = require('node:fs')
  const nodeModules = join(context.packager.projectDir, 'node_modules')
  if (existsSync(nodeModules) && lstatSync(nodeModules).isSymbolicLink()) {
    throw new Error('node_modules must be a real directory, not a symlink or junction (native dependencies would be dropped in packaged builds)')
  }
  const { assertMainRuntimeImports } = await import('./lib/main-runtime-imports.mjs')
  const filePatterns = (context.packager.config.files ?? []).flatMap(entry => typeof entry === 'string' ? [entry] : entry.filter ?? [])
  await assertMainRuntimeImports(context.packager.projectDir, filePatterns)
  const root = selectedPiRuntime(join(context.packager.projectDir, 'resources', 'pi-runtime'))
  if (!existsSync(join(root, 'dist', 'bundle', 'cli.js'))) throw new Error('Selected pi runtime is missing')
  const searchTools = join(context.packager.projectDir, 'resources', 'search-tools')
  const searchBinaries = { win32: ['rg.exe', 'fd.exe'], linux: ['rg', 'fd'] }[context.electronPlatformName]
  if (searchBinaries && !searchBinaries.every((file) => existsSync(join(searchTools, file)))) {
    throw new Error('Bundled rg/fd are missing; run npm run vendor:search-tools')
  }
  const extraResources = context.packager.config.extraResources ?? []
  for (const entry of [...extraResources]) {
    if (typeof entry === 'object' && ['pi-runtime/dist', 'pi-runtime/node_modules', 'pi-runtime/docs', 'pi-runtime/package.json'].includes(entry.to)) {
      const relative = entry.to.slice('pi-runtime/'.length)
      entry.from = join(root, relative)
      if (relative === 'docs' && !existsSync(entry.from)) extraResources.splice(extraResources.indexOf(entry), 1)
    }
  }
}
