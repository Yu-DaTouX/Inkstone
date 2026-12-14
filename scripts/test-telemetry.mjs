import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const {
    scrubUserText, cleanFeedbackRequest, cleanRendererError, TELEMETRY_FEEDBACK_MAX_CHARS, TELEMETRY_ERROR_MAX_CHARS,
    FEEDBACK_ATTACHMENT_MAX_COUNT, FEEDBACK_ATTACHMENT_MAX_BYTES, FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES
  } = await compile('src/shared/telemetry.ts')

  const home = 'C:\\Users\\Alice'
  const win = scrubUserText("ENOENT: open 'C:\\Users\\Alice\\.inkstone\\yan\\x.json'", home, 'Alice')
  ok(!win.includes('Alice') && win.includes("'~\\.inkstone"), 'Windows 反斜杠家目录换成 ~', win)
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
})
