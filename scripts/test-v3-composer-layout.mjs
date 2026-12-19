#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { fileURLToPath } from 'node:url'

const { ok, count: checks } = createCountingAssertions("✓ ")

async function loadLayout() {
  return importTestBundle({ entryPoints: [fileURLToPath(new URL('../src/renderer/src/features/composer/composer-layout.ts', import.meta.url))] })
}

const layout = await loadLayout()

ok(layout.composerMode('!ls') === 'bash' && layout.composerMode('/model') === 'cmd' && layout.composerMode('你好') === null, '模式徽标判据与 v3 现有 bash/ slash 一致')
ok(layout.composerLocalCommand('!ls', []) === true, '! 前缀是本地命令')
ok(layout.composerLocalCommand('/ultracode', [{ source: 'yan', name: 'ultracode' }]) === true, '单独的 /ultracode 走本地提示用法')
ok(layout.composerLocalCommand('/ultracode 审一遍接口', [{ source: 'yan', name: 'ultracode' }]) === false, '/ultracode 带任务按普通消息发送')
ok(layout.composerLocalCommand('/login', []) === true, '/login 是本地命令')
ok(layout.composerLocalCommand('/login extra', []) === true, '/login 带参数也是本地命令')
ok(
  layout.composerLocalCommand('/model x', [{ source: 'yan', name: 'Model' }]) === true,
  'yan/compatibility 命令名大小写不敏感'
)
ok(layout.composerLocalCommand('/model x', [{ source: 'pi', name: 'model' }]) === false, 'pi 命令不下发到本地通道')
ok(layout.composerLocalCommand('/nope', [{ source: 'yan', name: 'model' }]) === false, '未知命令不是本地命令')
ok(layout.composerLocalCommand(' /login', []) === false, '带前导空格的 /login 按普通文本发送')
ok(layout.composerLocalCommand('  !ls', []) === false, '带前导空格的 ! 不进直执行')
ok(layout.composerLocalCommand('/modely', [{ source: 'yan', name: 'model' }]) === false, '命令名需完整匹配')

ok(layout.composerMode('!!!急：帮我把报告改一下') === null, '!!! 后面是中文话：不进 Shell')
ok(layout.composerMode('!急') === null && layout.composerMode('!好的，继续') === null, '! 后紧跟中文：不进 Shell')
ok(layout.composerMode('!') === null && layout.composerMode('!!') === null, '只有 ! 时不进 Shell')
ok(layout.composerMode('! git status') === 'bash' && layout.composerMode('!!npm test') === 'bash', '! 后是命令词（可带空格、!! 不进上下文）才进 Shell')
ok(layout.composerMode('!ls桌面') === null, '命令词里夹中文不算命令')
ok(layout.composerLocalCommand('!!!急', []) === false, '不像命令的 ! 开头按普通消息发送')
for (const value of ['!!./工具.sh 参数', '!! { echo hello; }', '!!C:\\目录\\脚本.exe', '!!"/我的 目录/工具"', '!!~/工具', '!!../工具']) {
  const shell = layout.shellInputOf(value)
  ok(layout.composerMode(value) === 'bash' && shell?.excludeFromContext && shell.command === value.slice(2).trim(), `${value} 只在本地执行并排除上下文`)
}
for (const value of ['!!', '!!   ', '!!好的', '!!工具', '!!{ 你好; }', '!!{ echo hello', '!!??', '  !!npm test']) {
  ok(layout.composerLocalCommand(value, []) && !layout.shellInputOf(value) && layout.composerMode(value) === null, `${value} 只留在本地，不标为可执行命令`)
}
for (const value of ['!!!急', '!!! npm test', '!!!!', '!./工具.sh', '!{ echo hello; }']) {
  ok(!layout.composerLocalCommand(value, []) && !layout.shellInputOf(value), `${value} 仍为普通文本`)
}
{
  const shell = layout.shellInputOf('!!  npm run dev ')
  ok(shell?.command === 'npm run dev' && shell.excludeFromContext === true, 'shellInputOf 取出命令并标记不进上下文')
  ok(layout.shellInputOf('!./build.sh')?.command === './build.sh' && layout.shellInputOf('!"C:/a b/x.exe"')?.excludeFromContext === false, '路径和带引号的程序也算命令')
}
ok(layout.slashGroupOf({ source: 'yan', name: 'compact' }) === 'common' && layout.slashGroupOf({ source: 'yan', name: 'Model' }) === 'common', '/ 菜单：常用命令归「常用」')
ok(layout.slashGroupOf({ source: 'yan', name: 'scoped-models' }) === 'advanced' && layout.slashGroupOf({ source: 'pi', name: 'help' }) === 'advanced', '/ 菜单：术语命令和 pi 命令归「高级」')
ok(layout.slashGroupOf({ source: 'skill', name: 'x' }) === 'skill', '/ 菜单：技能保持自己的分组')
ok(layout.slashGroupRank({ source: 'yan', name: 'new' }) < layout.slashGroupRank({ source: 'skill', name: 'x' }) && layout.slashGroupRank({ source: 'skill', name: 'x' }) < layout.slashGroupRank({ source: 'yan', name: 'trust' }), '/ 菜单：常用在前，高级在最后')

ok(layout.composerPlaceholderKey({ bash: true, session: true, firstRun: true }) === 'composer.phBash', '占位符：bash 模式优先')
ok(layout.composerPlaceholderKey({ bash: false, session: true, firstRun: false }) === 'composer.phSession', '占位符：已有会话')
ok(layout.composerPlaceholderKey({ bash: false, session: false, firstRun: true }) === 'composer.phFirst', '占位符：首次使用')
ok(layout.composerPlaceholderKey({ bash: false, session: false, firstRun: false }) === 'composer.phDraft', '占位符：普通草稿')

console.log(`\n结果：${checks()} 项通过`)
