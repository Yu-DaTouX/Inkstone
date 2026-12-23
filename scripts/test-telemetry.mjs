import './lib/test-isolate.mjs'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

function sourceText(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
    .join('\n')
}

await runSuite(import.meta.url, async (ok, compile) => {
  const {
    scrubUserText, scrubEvent, cleanFeedbackRequest, cleanRendererError, TELEMETRY_FEEDBACK_MAX_CHARS, TELEMETRY_ERROR_MAX_CHARS,
    FEEDBACK_ATTACHMENT_MAX_COUNT, FEEDBACK_ATTACHMENT_MAX_BYTES, FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES,
    TELEMETRY_FEATURE_CHANNELS, featuresFromIpc, telemetryModelAttrs,
    telemetryErrorKey, admitError, TELEMETRY_ERRORS_PER_RUN, TELEMETRY_ERRORS_PER_DAY
  } = await compile('src/shared/telemetry.ts')

  const home = 'C:\\Users\\Alice'
  const win = scrubUserText("ENOENT: open 'C:\\Users\\Alice\\.inkstone\\yan\\x.json'", home, 'Alice')
  ok(!win.includes('Alice') && win.includes("'~\\.inkstone"), 'Windows 反斜杠家目录换成 ~', win)
  const scrubName = (text) => scrubUserText(text, home, 'Alice')
  const sent = scrubEvent({ message: 'at C:\\Users\\Alice\\x', contexts: { feedback: { contact_email: 'alice@example.com', name: 'Alice', message: 'hi Alice' }, device: { path: 'C:\\Users\\Alice' } } }, scrubName, scrubName)
  ok(sent.contexts.feedback.contact_email === 'alice@example.com' && sent.contexts.feedback.name === 'Alice' && !sent.contexts.feedback.message.includes('Alice') && !sent.message.includes('Alice') && !sent.contexts.device.path.includes('Alice'), '反馈联系方式保留原值，其余字段照旧清洗', JSON.stringify(sent))
  const slash = scrubUserText('at file:///C:/Users/Alice/AppData/Local/Programs/Inkstone/app.js:1:2', home, 'Alice')
  ok(!slash.includes('Alice') && slash.includes('file:///~/AppData'), '正斜杠与 file URL 形式的家目录也替换', slash)
  const escaped = scrubUserText('{"cwd":"C:\\\\Users\\\\Alice\\\\proj"}', home, 'Alice')
  ok(!escaped.includes('Alice'), 'JSON 转义后的双反斜杠路径也替换', escaped)
  const other = scrubUserText('D:\\Users\\Bob\\work and /home/carol/src', home, 'Alice')
  ok(!other.includes('Bob') && !other.includes('carol') && other.includes('<user>'), '其他用户目录段换成 <user>', other)
  const bare = scrubUserText('owner alice opened Alicesoft', '', 'Alice')
  ok(bare === 'owner <user> opened Alicesoft', '单独出现的用户名替换，词内不误伤', bare)
  const shortName = scrubUserText('an ab error', '', 'ab')
  ok(shortName === 'an ab error', '过短的用户名不做全文替换，避免误伤', shortName)

  ok(cleanFeedbackRequest({ message: '  hi  ' })?.message === 'hi' && !('contact' in cleanFeedbackRequest({ message: 'hi', contact: ' ' })), '反馈去空白，空联系方式省略')
  ok(cleanFeedbackRequest({ message: '   ' }) === null, '空反馈拒绝')
  ok(cleanFeedbackRequest({ message: 'x'.repeat(TELEMETRY_FEEDBACK_MAX_CHARS + 1) }) === null, '超长反馈拒绝')
  ok(cleanFeedbackRequest({ message: 'hi', contact: 'x'.repeat(201) }) === null, '超长联系方式拒绝')
  ok(cleanFeedbackRequest('hi') === null && cleanFeedbackRequest(null) === null, '非对象反馈拒绝')

  const png = { name: 'C:\\Users\\Alice\\Desktop\\shot.png', type: 'image/png', data: new Uint8Array([1, 2, 3]) }
  const withFile = cleanFeedbackRequest({ message: 'hi', attachments: [png, { name: '', type: 'bad type', data: new Uint8Array([4]) }] })
  ok(withFile?.attachments?.length === 2 && withFile.attachments[0].name === 'shot.png' && withFile.attachments[0].type === 'image/png', '附件只保留文件名，不带目录', withFile?.attachments?.[0])
  ok(withFile.attachments[1].name === 'attachment' && withFile.attachments[1].type === 'application/octet-stream', '缺名与非法类型用兜底值', withFile.attachments[1])
  ok(!('attachments' in cleanFeedbackRequest({ message: 'hi', attachments: [] })), '空附件列表省略')
  ok(cleanFeedbackRequest({ message: 'hi', attachments: Array.from({ length: FEEDBACK_ATTACHMENT_MAX_COUNT + 1 }, () => png) }) === null, '附件数超限拒绝')
  ok(cleanFeedbackRequest({ message: 'hi', attachments: [{ ...png, data: new Uint8Array(FEEDBACK_ATTACHMENT_MAX_BYTES + 1) }] }) === null, '单个附件超限拒绝')
  const big = { ...png, data: new Uint8Array(FEEDBACK_ATTACHMENT_MAX_BYTES) }
  ok(cleanFeedbackRequest({ message: 'hi', attachments: [big, big, png] }) === null && FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES === 2 * FEEDBACK_ATTACHMENT_MAX_BYTES, '附件总量超限拒绝')
  ok(cleanFeedbackRequest({ message: 'hi', attachments: [{ name: 'a', type: 'text/plain', data: 'abc' }] }) === null && cleanFeedbackRequest({ message: 'hi', attachments: [{ ...png, data: new Uint8Array(0) }] }) === null, '非字节或空内容附件拒绝')
  ok(cleanFeedbackRequest({ message: 'hi', attachments: 'x' }) === null, '附件字段非数组拒绝')

  const err = cleanRendererError({ kind: 'error', name: 'TypeError', message: 'boom', stack: 'TypeError: boom\n    at a (app.js:1:1)', extra: 1 })
  ok(err && err.kind === 'error' && err.name === 'TypeError' && !('extra' in err), '渲染错误只保留白名单字段', err)
  ok(cleanRendererError({ kind: 'other', message: 'x' }) === null && cleanRendererError({ kind: 'error', message: '' }) === null, '未知类型或空消息拒绝')
  const long = cleanRendererError({ kind: 'unhandledrejection', message: 'y'.repeat(TELEMETRY_ERROR_MAX_CHARS + 50) })
  ok(long?.message.length === TELEMETRY_ERROR_MAX_CHARS && long.kind === 'unhandledrejection', '超长错误消息截断', long?.message.length)

  const ev = (value, line = 10) => ({ exception: { values: [{ type: 'Error', value, stacktrace: { frames: [{ filename: 'app.js', function: 'tick', lineno: line }] } }] } })
  ok(telemetryErrorKey(ev('retry 3 failed for 0x1f2e after 1500ms')) === telemetryErrorKey(ev('retry 12 failed for 0xabcd after 90ms')), '数字与十六进制不同仍判为同一错误')
  ok(telemetryErrorKey(ev('run 0d6a1c2e-1111-4222-8333-944445555666 gone')) === telemetryErrorKey(ev('run 7b0e9f10-aaaa-4bbb-8ccc-ddddeeeeffff gone')), 'UUID 不同仍判为同一错误')
  ok(telemetryErrorKey(ev('boom', 10)) !== telemetryErrorKey(ev('boom', 11)) && telemetryErrorKey(ev('boom')) !== telemetryErrorKey(ev('bang')), '位置或文字不同算不同错误')
  ok(typeof telemetryErrorKey({ message: 'plain 42' }) === 'string' && typeof telemetryErrorKey({}) === 'string', '没有堆栈的事件也能算键')
  const state = { day: '', today: 0, run: 0, seen: new Set() }
  ok(admitError(state, 'a', '2026-12-14') && !admitError(state, 'a', '2026-12-14'), '同一错误每次运行只报一次')
  for (let i = 0; i < TELEMETRY_ERRORS_PER_RUN + 5; i++) admitError(state, `r${i}`, '2026-12-14')
  ok(state.run === TELEMETRY_ERRORS_PER_RUN && !admitError(state, 'late', '2026-12-14'), '单次运行上限', state.run)
  const daily = { day: '2026-12-14', today: TELEMETRY_ERRORS_PER_DAY, run: 0, seen: new Set() }
  ok(!admitError(daily, 'x', '2026-12-14'), '当天已到上限时拒绝（重启后仍生效）')
  ok(admitError(daily, 'x', '2026-12-15') && daily.today === 1 && daily.day === '2026-12-15', '跨天后重新计数')

  const mainSource = sourceText('src/main')
  const missing = [...Object.keys(TELEMETRY_FEATURE_CHANNELS), 'yan:setModel', 'yan:setThinking', 'yan:newSession', 'yan:patchSettings'].filter((channel) => !mainSource.includes(`'${channel}'`))
  ok(missing.length === 0, '功能白名单里的频道都在主进程注册', missing)
  ok(Object.values(TELEMETRY_FEATURE_CHANNELS).every((name) => /^[a-z_]+(\.[a-z_]+)?$/.test(name)), '功能名是固定的小写标识')
  ok(JSON.stringify(telemetryModelAttrs('anthropic', 'claude-sonnet-4-5')) === '{"provider":"anthropic","model":"claude-sonnet-4-5"}', '内置服务商保留模型名')
  ok(JSON.stringify(telemetryModelAttrs('acme-internal-proxy', 'secret-model')) === '{"provider":"custom"}', '自定义服务商只记 custom，不带模型名')
  ok(JSON.stringify(telemetryModelAttrs('openai', 'a b\\c')) === '{"provider":"openai"}' && JSON.stringify(telemetryModelAttrs(undefined, 'x')) === '{"provider":"custom"}', '异常模型名与缺失服务商不上报')
  const sw = featuresFromIpc('yan:setModel', ['google', 'gemini-3-pro', { runnerId: 'r1' }])
  ok(sw.length === 1 && sw[0].feature === 'model.switch' && sw[0].attrs.model === 'gemini-3-pro', '切换模型带服务商与模型名', sw)
  ok(featuresFromIpc('yan:setThinking', ['high', {}])[0].attrs.level === 'high' && !('level' in featuresFromIpc('yan:setThinking', ['../x'])[0].attrs), '思考档只保留小写单词')
  ok(featuresFromIpc('yan:newSession', [{ cwd: 'C:\\secret', worktree: true }])[0].feature === 'session.new_worktree' && featuresFromIpc('yan:newSession', [])[0].feature === 'session.new', '新建会话区分工作树且不带路径', featuresFromIpc('yan:newSession', [{ cwd: 'C:\\secret', worktree: true }]))
  const patch = featuresFromIpc('yan:patchSettings', [{ theme: 'dark', userAddress: '张三', 'bad key': 1 }])
  ok(patch.map((item) => item.attrs.key).join(',') === 'theme,userAddress' && !JSON.stringify(patch).includes('张三') && !JSON.stringify(patch).includes('dark'), '设置只记键名不记值', patch)
  ok(featuresFromIpc('yan:send', ['hello']).length === 0 && featuresFromIpc('yan:runnerStatuses', []).length === 0 && featuresFromIpc('yan:browser:open', ['https://x.test/?q=1'])[0].attrs && Object.keys(featuresFromIpc('yan:browser:open', ['https://x.test/?q=1'])[0].attrs).length === 0, '发送单独计数、轮询不计、参数不进属性')
})
