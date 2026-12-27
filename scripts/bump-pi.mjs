#!/usr/bin/env node
// 升级子模块 vendor/pi：检出 fork 远端已有的提交，构建、重新提取内置运行时并跑兼容测试。
// 用法：npm run bump:pi -- [<提交或分支，默认 .gitmodules 里 branch 指定的 fork 分支最新>] [--skip-tests]
//       npm run bump:pi -- --check   只核对当前指针对应的提交已推到 fork 远端
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
export const PI_SUBMODULE = 'vendor/pi'

// .gitmodules 里 vendor/pi 的 branch（默认 main）；子模块指针仍是具体提交，只有 bump:pi 才会跟到这个分支的最新提交
export function trackedBranch(appRoot = root) {
  try {
    return git(appRoot, ['config', '-f', '.gitmodules', `submodule.${PI_SUBMODULE}.branch`]) || 'main'
  } catch {
    return 'main'
  }
}

export function parseBumpArgs(argv, branch = 'main') {
  const flags = new Set(argv.filter((arg) => arg.startsWith('--')))
  const unknown = [...flags].filter((flag) => !['--check', '--skip-tests'].includes(flag))
  if (unknown.length) throw new Error(`不认识的参数：${unknown.join(' ')}`)
  const refs = argv.filter((arg) => !arg.startsWith('--'))
  if (refs.length > 1) throw new Error('只能指定一个提交或分支')
  return { ref: refs[0] ?? `origin/${branch}`, check: flags.has('--check'), skipTests: flags.has('--skip-tests') }
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function assertCleanCheckout(dir) {
  const dirty = git(dir, ['status', '--porcelain', '--untracked-files=no'])
  if (dirty) throw new Error(`${PI_SUBMODULE} 里有未提交的改动，先在 fork 里提交并推送：\n${dirty}`)
}

// 拉取远端分支后，确认提交已在某个远端分支上；未推送的提交让 CI 和别的机器都检出不到
export function resolvePushedCommit(dir, ref, { fetch = true } = {}) {
  if (fetch) {
    // 子模块常是浅克隆，补全历史后才能判断提交是否在远端分支上
    const shallow = git(dir, ['rev-parse', '--is-shallow-repository']) === 'true'
    // 子模块默认只跟踪 main，这里拉全部分支，推到其他分支的提交也认
    const all = '+refs/heads/*:refs/remotes/origin/*'
    git(dir, ['fetch', '--quiet', ...(shallow ? ['--unshallow'] : []), 'origin', all])
  }
  // 子模块本地分支可能长期停在旧指针，裸分支名优先取刚抓取的远端引用。
  let target = ref
  if (!/^(?:origin\/|refs\/|HEAD$|[a-f\d]{40}$)/i.test(ref)) {
    const remote = `refs/remotes/origin/${ref}`
    try {
      git(dir, ['show-ref', '--verify', '--quiet', remote])
      target = remote
    } catch {
      // 短提交号、标签或只有本地的引用仍交给下方的提交解析和远端包含检查。
    }
  }
  let sha
  try {
    sha = git(dir, ['rev-parse', '--verify', '--quiet', `${target}^{commit}`])
  } catch {
    throw new Error(`${PI_SUBMODULE} 里找不到 ${ref}`)
  }
  const branches = git(dir, ['branch', '-r', '--contains', sha])
  if (!branches) {
    const shallow = git(dir, ['rev-parse', '--is-shallow-repository']) === 'true'
    throw new Error(shallow
      ? `${sha} 不在本地已有的远端分支历史里（子模块是浅克隆）。先运行 git -C ${PI_SUBMODULE} fetch --unshallow 再试`
      : `${sha} 还没推到 fork 远端：先在 ${PI_SUBMODULE} 里 git push，再升级指针`)
  }
  return sha
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`命令失败（退出码 ${result.status}）：${command} ${args.join(' ')}`)
}

function npm(args, cwd) {
  // Windows 上 npm 是 npm.cmd，需要经 shell 启动
  run('npm', args, { cwd, shell: process.platform === 'win32' })
}

async function main() {
  const options = parseBumpArgs(process.argv.slice(2), trackedBranch())
  const dir = join(root, PI_SUBMODULE)
  if (!existsSync(join(dir, '.git'))) run('git', ['submodule', 'update', '--init', PI_SUBMODULE])

  if (options.check) {
    // 读暂存区里的指针：提交前也能核对，提交后与 HEAD 一致
    const recorded = git(root, ['rev-parse', `:${PI_SUBMODULE}`])
    resolvePushedCommit(dir, recorded)
    console.log(`✓ ${PI_SUBMODULE} 指针 ${recorded.slice(0, 9)} 已在 fork 远端`)
    return
  }

  assertCleanCheckout(dir)
  const before = git(dir, ['rev-parse', 'HEAD'])
  const sha = resolvePushedCommit(dir, options.ref)
  console.log(`pi 子模块：${before.slice(0, 9)} → ${sha.slice(0, 9)}`)
  git(dir, ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', sha])

  npm(['ci'], dir)
  npm(['run', 'build'], dir)
  const env = { ...process.env }
  delete env.YAN_PI_SRC
  // 同一 pi 版本号下 fork 提交也会变，必须强制重新提取
  run(process.execPath, [join(root, 'scripts', 'upgrade-pi.mjs'), '--force'], { env })
  if (!options.skipTests) run(process.execPath, [join(root, 'scripts', 'test-unit.mjs'), 'test-pi-compatibility'], { env })

  console.log('\n完成。按文件暂存并提交：')
  console.log(`  git add ${PI_SUBMODULE}`)
  console.log('  git add resources/pi-extensions/generated/pi-model-catalog.json（有变化时）')
  console.log('提交后重启砚，新的 pi 才会生效。')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(`✗ ${error.message}`)
    process.exit(1)
  })
}
