import './lib/test-isolate.mjs'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { withTestDir } from './lib/test-env.mjs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

let passed = 0
let failed = 0
function ok(condition, label) {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${label}`)
  } else {
    failed += 1
    console.error(`  ✗ ${label}`)
  }
}

async function loadRuntime() {
  const { build } = await import('esbuild')
  const outfile = join('out', 'test', 'native-session-runtime.mjs')
  await build({
    entryPoints: ['src/main/native-session-runtime.ts'],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent'
  })
  return import(pathToFileURL(join(process.cwd(), outfile)).href)
}

async function run() {
  await withTestDir('native-no-bundle-', async cwd => {
    const child = spawnSync(process.execPath, [join(process.cwd(), 'scripts/test-native-session-live.mjs')], {
      cwd, windowsHide: true, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, APPDATA: cwd, PATH: '', HOME: cwd, USERPROFILE: cwd }
    })
    ok(child.status === 1 && /缺少随包 pi/.test(child.stderr) && /resources[\\/]pi-runtime/.test(child.stderr) &&
      /全局 pi/.test(child.stderr), '缺失运行时须在启动前明确报错，不回退全局 pi 或静默跳过')
  })
  const runtime = await loadRuntime()

  console.log('NativeSessionRuntime 原生 RPC 调度')
  const calls = []
  const transport = {
    async command(type, payload, opts) {
      calls.push({ type, payload, opts })
      switch (type) {
        case 'navigate_tree':
          if (payload.targetId === 'busy-node') return { success: false, error: 'Session is busy' }
          return {
            success: true,
            data: { cancelled: false, requestedTargetId: payload.targetId, leafId: 'leaf-9', branchIds: ['leaf-9'], sessionFile: '/tmp/s.jsonl' }
          }
        case 'set_label':
          return { success: true, data: { targetId: payload.targetId, label: String(payload.label ?? '').trim() || null } }
        case 'reload':
          return { success: true, data: { reloaded: true } }
        case 'get_package_resources':
          return { success: true, data: { paths: ['/ext/a.js'] } }
        case 'get_scoped_models':
          return { success: true, data: { scoped: [{ provider: 'a', id: 'b', name: 'B', thinkingLevel: 'high' }], enabledModels: ['a/b'] } }
        case 'set_scoped_models':
          return { success: true, data: { settingsFile: '/agent/settings.json', patterns: payload.patterns?.length ? payload.patterns : null, effective: 'next-session' } }
        case 'get_project_trust':
          return { success: true, data: { cwd: 'C:\\proj\\sub', entry: 'C:\\proj', decision: true, effectiveTrusted: true } }
        case 'get_tree':
          return {
            success: true,
            data: {
              leafId: 'u2',
              tree: [
                { entry: { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: 'hi' } }, parentId: null },
                { entry: { type: 'message', id: 'u2', parentId: 'u1', message: { role: 'user', content: 'branch' } }, parentId: 'u1', label: 'branch' }
              ]
            }
          }
        default:
          return { success: false, error: `unexpected ${type}` }
      }
    }
  }

  const host = new runtime.NativeSessionRuntime(transport, 5_000)
  ok(host.isReady === true, '原生 RPC 运行时创建即就绪')
  ok(host.bridgeCapabilities.includes('navigate_tree') && host.bridgeCapabilities.includes('set_label'), '暴露原生会话能力')

  const nav = await host.navigateTree('e-1')
  ok(nav.ok && nav.leafId === 'leaf-9' && nav.branchIds[0] === 'leaf-9', 'navigateTree 直接调用 navigate_tree RPC')

  const navSummary = await host.navigateTree('e-2', { summarize: true })
  const summaryCall = calls.at(-1)
  ok(navSummary.ok && summaryCall.payload.summarize === true && summaryCall.opts.timeoutMs >= 300_000, '带分支摘要的 navigateTree 放宽超时至 5 分钟')

  const root = { requestedTargetId: 'first', cancelled: false, leafId: null, branchIds: [] }
  const navigate = data => new runtime.NativeSessionRuntime({ command: async () => ({ success: true, data }) }).navigateTree('first')
  ok((await navigate(root)).leafId === null, '明确回到根节点的回执有效')
  for (const invalid of [{ leafId: undefined }, { requestedTargetId: 'other' }, { branchIds: ['old'] }, { cancelled: undefined }]) {
    const rejected = await navigate({ ...root, ...invalid }).then(() => false, () => true)
    ok(rejected, '不将缺失或不一致的回执误认为回到根节点：' + Object.keys(invalid)[0])
  }

  let busyErr
  try {
    await host.navigateTree('busy-node')
  } catch (err) {
    busyErr = err
  }
  ok(busyErr?.code === 'busy', '会话忙碌错误映射为 NativeBridgeError(busy)')

  const label = await host.setLabel('e-1', '  重点  ')
  ok(label.ok && label.label === '重点', 'setLabel 直接调用 set_label RPC')

  const rel = await host.reload()
  ok(rel.ok === true && calls.at(-1).type === 'reload' && calls.at(-1).opts.timeoutMs === runtime.RELOAD_TIMEOUT_MS, 'reload 使用 reload RPC 与 120s 超时')

  const pkg = await host.packageResourcePaths()
  ok(Array.isArray(pkg) && pkg[0] === '/ext/a.js', 'packageResourcePaths 直接调用 get_package_resources RPC')

  const scoped = await host.getScopedModels()
  ok(scoped.scopedModels[0]?.key === 'a/b' && scoped.scopedModels[0]?.thinkingLevel === 'high' && !scoped.scopeIsAll, 'getScopedModels 解析原生响应')

  const saved = await host.saveScopedModels(['a/b'])
  ok(saved.ok && saved.requiresRestart && saved.settingsPath === '/agent/settings.json' && saved.enabledModels[0] === 'a/b', 'saveScopedModels 直接调用 set_scoped_models RPC')

  const trust = await host.getProjectTrust()
  ok(trust.effectiveTrusted && !trust.explicitDecision && trust.ancestorTrustPath === 'C:\\proj', 'getProjectTrust 区分显式信任与祖先目录继承')

  const tree = await host.readTree('sess-1')
  const treeCall = calls.at(-1)
  ok(treeCall.type === 'get_tree' && treeCall.payload.slim === true && treeCall.payload.flat === true && treeCall.payload.expectedSessionId === 'sess-1', 'readTree 请求所属会话的扁平轻量树')
  ok(tree?.leafId === 'u2' && tree.tree[1]?.parentId === 'u1' && tree.tree[1]?.label === 'branch', '扁平树保留父节点及书签')

  const timeoutHost = new runtime.NativeSessionRuntime({ command: () => new Promise(() => {}) }, 30)
  let timeoutErr
  try {
    await timeoutHost.getScopedModels()
  } catch (err) {
    timeoutErr = err
  }
  ok(timeoutErr?.code === 'timeout', '超时映射为 NativeBridgeError(timeout)')

  ok(!existsSync(join(process.cwd(), 'resources', 'pi-extensions', 'native-session-bridge.js')), '已彻底移除旧的 native-session-bridge.js 扩展')

  console.log(`\n结果：${passed} 项通过，${failed} 项失败`)
  process.exit(failed ? 1 : 0)
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
