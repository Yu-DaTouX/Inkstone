import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

if (process.platform !== 'win32') {
  console.log('skip win-sys build on non-win32')
  process.exit(0)
}

function newestDir(base) {
  if (!existsSync(base)) return null
  const entries = readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  return entries.length ? join(base, entries[0]) : null
}

function resolveMsvcEnv(baseEnv) {
  if (baseEnv.LIB && baseEnv.VCINSTALLDIR) return baseEnv
  const env = { ...baseEnv }
  const roots = [
    'C:\\Program Files\\Microsoft Visual Studio',
    'C:\\Program Files (x86)\\Microsoft Visual Studio'
  ]
  let vcBin = null
  let vcLib = null
  for (const root of roots) {
    if (!existsSync(root)) continue
    const years = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== 'Installer' && e.name !== 'Shared')
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const year of years) {
      for (const edition of ['BuildTools', 'Community', 'Professional', 'Enterprise']) {
        const msvc = newestDir(join(root, year, edition, 'VC', 'Tools', 'MSVC'))
        if (!msvc) continue
        const bin = join(msvc, 'bin', 'Hostx64', 'x64')
        const lib = join(msvc, 'lib', 'x64')
        if (existsSync(join(bin, 'link.exe')) && existsSync(lib)) {
          vcBin = bin
          vcLib = lib
          break
        }
      }
      if (vcBin) break
    }
    if (vcBin) break
  }
  const kitsLib = newestDir('C:\\Program Files (x86)\\Windows Kits\\10\\Lib')
  if (vcBin && vcLib && kitsLib) {
    const um = join(kitsLib, 'um', 'x64')
    const ucrt = join(kitsLib, 'ucrt', 'x64')
    env.PATH = `${vcBin};${env.PATH ?? env.Path ?? ''}`
    env.LIB = [vcLib, um, ucrt, env.LIB].filter(Boolean).join(';')
  }
  return env
}

const crateDir = resolve('native/win-sys')
const outFile = resolve('resources/win-sys/win-sys.node')
const env = resolveMsvcEnv(process.env)

execFileSync('cargo', ['build', '--release', '--manifest-path', resolve(crateDir, 'Cargo.toml')], {
  stdio: 'inherit',
  env
})

mkdirSync(dirname(outFile), { recursive: true })
copyFileSync(resolve(crateDir, 'target/release/win_sys.dll'), outFile)
console.log(`built ${outFile}`)
