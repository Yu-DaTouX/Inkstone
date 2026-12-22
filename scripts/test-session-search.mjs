import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { visibleMessage, queryTokens, snippetAround } = await compile('src/shared/session-search-text.ts')
  const line = (message, extra = {}) => JSON.stringify({ type: 'message', ...extra, message })
  const textOf = (message) => visibleMessage(line(message))?.text ?? null

  const user = visibleMessage(line({ role: 'user', content: '帮我分析 APK 签名校验' }, { timestamp: '2026-12-01T00:00:00.000Z' }))
  ok(user?.role === 'user' && user.text === '帮我分析 APK 签名校验' && user.at === Date.parse('2026-12-01T00:00:00.000Z'), '用户消息带角色、时间与文字')
  ok(visibleMessage(line({ role: 'user', content: '没有时间' }))?.at === 0, '缺时间记为 0')
  ok(textOf({ role: 'assistant', content: [{ type: 'thinking', thinking: '内部思考' }, { type: 'text', text: '用 jadx 反编译' }] }) === '用 jadx 反编译', '助手只取正文，不取思考')
  ok(textOf({ role: 'toolResult', content: [{ type: 'text', text: 'secret-token-123' }] }) === null, '工具结果不进索引')
  ok(textOf({ role: 'assistant', content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'echo hidden-cmd' } }] }) === null, '工具调用不进索引')
  ok(textOf({ role: 'user', content: [{ type: 'text', text: '多行\n内容   压成一行' }, { type: 'image', data: 'xxxx' }] }) === '多行 内容 压成一行', '多行与连续空白压成一行')
  ok(visibleMessage('') === null && visibleMessage('这一行不是 JSON "message"') === null && visibleMessage(JSON.stringify({ type: 'session', id: 's1' })) === null, '空行、坏行与其他条目不抛错')

  ok(JSON.stringify(queryTokens('  apk   签名  apk ')) === JSON.stringify(['apk', '签名']), '查询按空白拆词并去重')
  ok(queryTokens('a b c d e f g h').length === 6, '词数封顶')
  ok(queryTokens('   ').length === 0, '空查询没有词')

  ok(snippetAround('帮我分析 APK 签名校验', ['apk']) === '帮我分析 APK 签名校验', '片段保留原文大小写，短文本不加省略号')
  ok(snippetAround('a.b*c(d)', ['.b*c(']).includes('.b*c('), '查询里的正则符号按字面匹配')
  const cut = snippetAround(`${'前'.repeat(200)}关键词${'后'.repeat(200)}`, ['关键词'])
  ok(cut.includes('关键词') && cut.startsWith('…') && cut.endsWith('…') && cut.length < 130, '片段取命中处前后一小段并加省略号')
})
