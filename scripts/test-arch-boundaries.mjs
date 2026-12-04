import { runSuite } from './lib/test-suite.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ALLOWED_ROOT_DOCS = new Set(['AGENTS.md', 'README.md', 'THIRD-PARTY.md'])
const ALLOWED_NON_MJS_TESTS = new Set(['test-hermes-plugin.py'])
const ELECTRON_LAUNCHERS = ['scripts/launch.mjs', 'scripts/test-live.mjs', 'debug/lib/env.mjs']
const IMPORT_SPEC_RE = /(?:from|import)\s*['"]([^'"]+)['"]/g

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, out)
    else out.push(full.replace(/\\/g, '/'))
  }
  return out
}

export function findRendererImportViolations(files, read = (p) => readFileSync(p, 'utf8')) {
  const violations = []
  for (const file of files) {
    const text = read(file)
    for (const match of text.matchAll(IMPORT_SPEC_RE)) {
      const spec = match[1]
      if (
        /(?:^|\/)(?:main|preload)(?:\/|$)/.test(spec) ||
        spec.includes('pi-runtime') ||
        spec.includes('@mariozechner') ||
        spec === 'electron' ||
        spec.startsWith('electron/')
      ) {
        violations.push(`${file} -> ${spec}`)
      }
    }
  }
  return violations
}

export function findUnexpectedPublicDocs(trackedFiles) {
  return trackedFiles
    .filter((file) => /\.(md|mdc|rules)$/i.test(file))
    .filter((file) => !file.startsWith('resources/skills/') && !file.startsWith('integrations/'))
    .filter((file) => !ALLOWED_ROOT_DOCS.has(file))
}

await runSuite(import.meta.url, async (ok) => {
  const rendererFiles = walkFiles('src/renderer').filter((file) => /\.(ts|tsx)$/.test(file))
  const violations = findRendererImportViolations(rendererFiles)
  ok(violations.length === 0, '渲染端不直接导入 main / preload / pi-runtime / @mariozechner / electron', violations.join('; '))
  ok(
    findRendererImportViolations(['a.ts'], () => "import x from '../../main/agent'\nimport { app } from 'electron'").length === 2,
    '渲染端导入边界检查能捕获违规导入'
  )

  const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 })
    .split(/\r?\n/)
    .filter(Boolean)
  const unexpectedDocs = findUnexpectedPublicDocs(tracked)
  ok(unexpectedDocs.length === 0, '公开仓库只维护根 README.md / THIRD-PARTY.md / AGENTS.md，不另建散落文档', unexpectedDocs.join(', '))
  ok(findUnexpectedPublicDocs(['docs/ARCHITECTURE.md', 'AGENTS.md', 'resources/skills/x/SKILL.md']).join(',') === 'docs/ARCHITECTURE.md', '文档边界检查能发现多余的公开文档')

  const shells = readdirSync('src/renderer/src/app').filter((name) => /^Shell.*\.tsx$/i.test(name))
  ok(shells.length === 1 && shells[0] === 'ShellV3.tsx', '界面保持 ShellV3.tsx 单外壳', shells.join(', '))

  const nonMjsTests = readdirSync('scripts')
    .filter((name) => name.startsWith('test-') && !name.endsWith('.mjs'))
    .filter((name) => !ALLOWED_NON_MJS_TESTS.has(name))
  ok(nonMjsTests.length === 0, '新测试脚本统一写成 scripts/test-*.mjs', nonMjsTests.join(', '))

  const dirtyLaunchers = ELECTRON_LAUNCHERS.filter((file) => !readFileSync(file, 'utf8').includes('ELECTRON_RUN_AS_NODE'))
  ok(dirtyLaunchers.length === 0, 'Electron 启动脚本均自动清除 ELECTRON_RUN_AS_NODE', dirtyLaunchers.join(', '))

  const require = createRequire(import.meta.url)
  const beforePack = require('./pi-runtime-before-pack.cjs')
  const scratch = mkdtempSync(join(tmpdir(), 'inkstone-beforepack-'))
  try {
    const realTarget = join(scratch, 'real-nm')
    const proj = join(scratch, 'proj')
    mkdirSync(realTarget, { recursive: true })
    mkdirSync(proj, { recursive: true })
    symlinkSync(realTarget, join(proj, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
    let rejected = false
    try {
      await beforePack({ packager: { projectDir: proj, config: { files: [], extraResources: [] } }, electronPlatformName: 'win32' })
    } catch (error) {
      rejected = /real directory/i.test(String(error?.message ?? error))
    }
    ok(rejected, 'beforePack 拦截联接/符号链接 node_modules')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
