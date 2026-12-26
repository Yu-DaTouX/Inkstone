import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `export * from './src/shared/mention-refs'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  ok(m.parseMentionQuery('session:release').kind === 'session' && m.parseMentionQuery('session:release').term === 'release', '解析英文 @session: 前缀')
  ok(m.parseMentionQuery('记忆：倒后镜').kind === 'memory' && m.parseMentionQuery('记忆：倒后镜').term === '倒后镜', '解析中文全角冒号 @记忆：前缀')
  ok(m.parseMentionQuery('artifact:report.html').kind === 'artifact', '解析 @artifact: 前缀')
  ok(m.parseMentionQuery('src/main.ts').kind === null, '无前缀时保持默认文件补全')

  for (const path of ['S:\\src', 'm:/notes', 'A:\\', 'f:/src/main.ts']) {
    const parsed = m.parseMentionQuery(path)
    ok(!parsed.explicitPrefix && parsed.kind === null && parsed.term === path, '盘符绝对路径不能解释为引用类别：' + path)
  }
  ok(m.parseMentionQuery('s:release').kind === 'session', '普通单字母分类仍可用')
  const emptyHints = m.matchingKindHints('')
  ok(emptyHints.some((h) => h.kind === 'session') && emptyHints.some((h) => h.kind === 'memory') && emptyHints.some((h) => h.kind === 'artifact'), '空查询提示多类型前缀')
  ok(m.matchingKindHints('mem').length === 1 && m.matchingKindHints('mem')[0].kind === 'memory', '前缀模糊匹配 memory:')
  ok(m.matchingKindHints('memory:foo').length === 0, '已带冒号后不再重复显示前缀提示')

  const filtered = m.filterMentionCandidates(
    [
      { id: '1', kind: 'session', label: '0.20.6 发布验收', description: '/s/1', insertValue: 'session:0.20.6 发布验收' },
      { id: '2', kind: 'session', label: 'Android 加密向量', description: '/s/2', insertValue: 'session:Android 加密向量' }
    ],
    'android 向量'
  )
  ok(filtered.length === 1 && filtered[0].id === '2', '支持多词过滤候选对象')
  ok(m.formatMentionToken('memory', '倒后镜') === 'memory:倒后镜', '非文件引用格式化带类型前缀')
  ok(m.formatMentionToken('file', 'src/a.ts') === 'src/a.ts', '文件引用保持原路径')
})
