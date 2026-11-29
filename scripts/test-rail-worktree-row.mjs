import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runSuite } from './lib/test-suite.mjs'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

await runSuite(import.meta.url, async (ok) => {
  const rail = await read('src/renderer/src/ui/Rail.tsx')
  const overview = await read('src/renderer/src/features/workbench/OverviewPane.tsx')

  ok(rail.includes('noTip?: boolean'), 'RailRow 声明 noTip')
  ok(/const tip = noTip \? undefined : \(title \?\? label\)/.test(rail), 'noTip 时不回落到 label 作为悬浮提示')
  ok(/<span className="ui-rail-row__lead"[\s\S]{0,80}/.test(rail), '结构未变，仍渲染 lead 图标位')

  const row = /<RailRowMenu[\s\S]*?testId="wb-rail-worktree"[\s\S]*?\/>/.exec(overview)
  assert.ok(row, '找到工作树行')
  ok(row[0].includes('noTip'), '工作树行关闭悬浮提示')
  ok(!row[0].includes('worktreeTip'), '工作树行不再拼接工作树说明与路径作为 tooltip')
  ok(row[0].includes('icon={<GitBranch'), '工作树行使用分支图标')
  ok(!row[0].includes('FolderGit2'), '工作树行不再用带文件夹的图标')

  ok(overview.includes('function RailRowMenu') && overview.includes('noTip?: boolean'), 'RailRowMenu 透传 noTip')
  ok(!overview.includes('worktreeTip'), '工作树说明文案已随提示一起移除')
  ok(/title=\{`\$\{text\.branchLabel\}/.test(overview), '分支行仍保留原有提示')
})
