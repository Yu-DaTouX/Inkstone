import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'

const { ok, deepEqual: eq, count: checks } = createCountingAssertions()

const Change = await importTestBundle({ entryPoints: ['src/renderer/src/features/permission-confirm/permission-change.ts'], platform: 'neutral' })

ok(Change.permissionChangeNeedsConfirm('danger', 'all') === true, '放宽到全部直接执行要确认')
ok(Change.permissionChangeNeedsConfirm('all', 'danger') === false, '收紧不要确认')
ok(Change.permissionChangeNeedsConfirm('all', 'all') === false, '已是全部直接执行时不再确认')

function ports(current) {
  const calls = []
  return {
    calls,
    ports: { current: () => current, apply: (mode) => calls.push(['apply', mode]), ask: (mode) => calls.push(['ask', mode]) }
  }
}

{
  const { calls, ports: p } = ports('danger')
  eq(Change.requestPermissionChange(p, 'all'), 'confirm', '放宽返回等待确认')
  eq(calls, [['ask', 'all']], '放宽只弹确认，不写设置')
}
{
  const { calls, ports: p } = ports('all')
  eq(Change.requestPermissionChange(p, 'danger'), 'applied', '收紧直接生效')
  eq(calls, [['apply', 'danger']], '收紧不弹确认')
}
{
  const { calls, ports: p } = ports('danger')
  eq(Change.requestPermissionChange(p, 'danger'), 'unchanged', '同档不动')
  eq(calls, [], '同档不写也不问')
}

{
  let notified = 0
  const off = Change.subscribePermissionConfirm(() => notified++)
  Change.setPendingPermissionMode('all')
  ok(Change.pendingPermissionMode() === 'all', '确认框等待中')
  eq(Change.takePendingPermissionMode(), 'all', '确认时取出等待的档位')
  ok(Change.pendingPermissionMode() === null, '取出后清空')
  eq(Change.takePendingPermissionMode(), null, '没有等待时确认不放行任何档位')
  off()
  eq(notified, 2, '等待与清空各通知一次')
}

// 各入口都走 requestPermissionMode；除它以外渲染端不直接写 permissionMode
const ENTRIES = {
  'src/renderer/src/t3/adapters/composer-permissions.ts': '输入框权限按钮与模型菜单开关',
  'src/renderer/src/features/commands/CommandPalette.tsx': '命令面板',
  'src/renderer/src/features/settings/general/SecuritySettings.tsx': '设置页'
}
for (const [file, name] of Object.entries(ENTRIES)) {
  const source = await readFile(file, 'utf8')
  ok(/\brequestPermissionMode\b/.test(source), `${name}走同一个 requestPermissionMode`)
}
const bar = await readFile('src/renderer/src/t3/components/chat/ComposerControlsBar.tsx', 'utf8')
ok(/<ComposerAccessFooter[\s\S]*?onModeChange=\{permissions\.requestMode\}/.test(bar), '模型菜单底部开关走 requestMode')
ok(!/permissions\.setMode/.test(bar), '模型菜单不再有绕过确认的 setMode')

async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await walk(path))
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|stories)\.tsx?$/.test(entry.name)) out.push(path)
  }
  return out
}
const writers = []
for (const file of await walk('src/renderer/src')) {
  const source = await readFile(file, 'utf8')
  if (/(?:patchSettings|setSettings)\(\s*\{[^}]*\bpermissionMode\b/.test(source)) writers.push(file.replaceAll('\\', '/'))
}
eq(writers, ['src/renderer/src/features/permission-confirm/request-permission.ts'], '渲染端只有 request-permission 写权限档')

const shell = await readFile('src/renderer/src/app/ShellV3.tsx', 'utf8')
ok(/<PermissionAllConfirm \/>/.test(shell), '确认框在主界面全局挂一次')
const dialog = await readFile('src/renderer/src/features/permission-confirm/PermissionAllConfirm.tsx', 'utf8')
ok(/tone="danger"/.test(dialog), '确认框用 danger 语气（焦点默认落在取消）')

console.log(`\n${checks()} 项通过`)
