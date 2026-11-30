import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { toastHeadline, TOAST_TITLE_MAX } = await compile('src/shared/toast-text.ts')
  ok(toastHeadline('第一行标题\n第二行细节') === '第一行标题', '通知标题：只取第一行')
  ok(toastHeadline('  模型额度已到限，已停止自动重试。模型额度已用尽  ') === '模型额度已到限，已停止自动重试。', '通知标题：取第一句并去空白')
  ok(toastHeadline('') === '' && toastHeadline('   ') === '', '通知标题：空文本返回空')
  const long = 'x'.repeat(TOAST_TITLE_MAX + 20)
  const short = toastHeadline(long)
  ok(short.length === TOAST_TITLE_MAX && short.endsWith('…'), '通知标题：超长截断并加省略号', short)
  ok(toastHeadline('English error message. More detail follows') === 'English error message.', '通知标题：英文按句号断句')
})
