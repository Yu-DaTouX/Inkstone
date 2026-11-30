import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

await runSuite(import.meta.url, async (ok) => {
  const source = await read('src/renderer/src/t3/components/ThreadStatusIndicators.tsx')
  const mark = /export function ThreadWorktreeIndicator[\s\S]*?\n}\n/.exec(source)
  assert.ok(mark, '找到侧栏工作树标记')
  const body = mark[0]

  ok(body.includes('GitBranch'), '标记使用分支图标')
  ok(!body.includes('FolderGit2'), '标记不再用带文件夹的图标')
  ok(!/Tooltip|TooltipHint|TooltipTrigger/.test(body), '悬停不再弹工作树提示')
  ok(/role="img"/.test(body), '仍以图像角色暴露给读屏')
  ok(/aria-label=\{branch \? t\("sidebar\.t3\.worktreeBranch"/.test(body), '读屏仍能听到路径与分支')
  ok(body.includes('if (!path) return null'), '没有工作树时不渲染标记')

  const diff = /export function ThreadDiffCount[\s\S]*?\n}\n/.exec(source)
  assert.ok(diff, '同文件的改动行数不受影响')
  ok(diff[0].includes('t3-diff-count'), '改动行数保持原样')
})
