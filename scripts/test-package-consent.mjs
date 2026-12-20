import { runSuite } from './lib/test-suite.mjs'
import { mock } from 'node:test'

await runSuite(import.meta.url, async (ok, compile) => {
  const { askPackageConsent } = await compile('src/main/capabilities/package-consent.ts', { external: ['electron'] })
  const { optionClickAnswer } = await compile('src/renderer/src/features/session/question-keys.ts')
  const demo = { title: 'pi-demo', source: 'npm:pi-demo@1.0.0', projectId: 'p', cwd: '/work/demo', digest: 'abcdef0123456789' }
  const run = async ({ answers, trusted = false, trustOk = true }) => {
    const asked = []
    const trustCalls = []
    const choice = await askPackageConsent({
      ...demo, trusted,
      ask: async (request) => {
        asked.push(request)
        const next = answers.shift()
        if (next instanceof Error) throw next
        if (typeof next === 'number') return optionClickAnswer(request, next, 1)
        if (typeof next === 'string') return { value: next }
        return next ?? { cancelled: true }
      },
      allowTrust: async (cwd) => { trustCalls.push(cwd); return trustOk ? { ok: true } : { ok: false, error: 'disk' } }
    })
    return { choice, asked, trustCalls }
  }
  const trustedAllow = await run({ answers: [1], trusted: true })
  ok(trustedAllow.choice === 'allow' && trustedAllow.asked.length === 1 && trustedAllow.trustCalls.length === 0, '已信任的项目只问一步，默认不跑安装脚本')
  ok(/读写你的文件、联网/.test(trustedAllow.asked[0].message) && trustedAllow.asked[0].options.length === 3, '第一步一句话说清后果，安装脚本是单独的高级选项')
  const scripts = await run({ answers: [2], trusted: true })
  ok(scripts.choice === 'allow-with-lifecycle-scripts', '选高级项才允许安装脚本')
  const untrusted = await run({ answers: [1, 1] })
  ok(untrusted.choice === 'allow' && untrusted.asked.length === 2 && /信任项目/.test(untrusted.asked[1].title) && untrusted.trustCalls[0] === '/work/demo', '未信任的项目第二步单独确认信任，确认后才写信任')
  ok(untrusted.asked.every(q => q.packageConsentIds[0] === 'deny' && !q.placeholder), '两步的首个焦点都是拒绝，不提示自由回复')
  const refuseTrust = await run({ answers: [1, 0] })
  ok(refuseTrust.choice === 'deny' && refuseTrust.trustCalls.length === 0, '不信任项目就不装，也不写信任')
  const trustFails = await run({ answers: [1, 1], trustOk: false })
  ok(trustFails.choice === 'deny', '写信任失败时不装')
  const denied = await run({ answers: [0] })
  ok(denied.choice === 'deny' && denied.asked.length === 1, '拒绝时不再问信任')
  const [install, trust] = untrusted.asked
  for (const typed of ['换个包吧', install.options[1], install.options[2], 'allow', 'allow-with-lifecycle-scripts']) {
    const result = await run({ answers: [typed], trusted: true })
    ok(result.choice === 'deny', `自由回复不能授权：${typed}`)
  }
  for (const reply of [trust.options[1], 'trust', { confirmed: true, value: 'allow' }, { confirmed: false, value: 'trust' }, { confirmed: true, value: 'trust', cancelled: true }, new Error('question_timeout')]) {
    const result = await run({ answers: [1, reply] })
    ok(result.choice === 'deny' && !result.trustCalls.length, '信任必须独立确认，文字、上一张卡的选项、取消和超时均不写入')
  }
  for (const reply of [{ confirmed: true, value: 'allow', cancelled: true }, { confirmed: true, value: install.options[1] }, new Error('question_timeout')]) {
    const result = await run({ answers: [reply] })
    ok(result.choice === 'deny' && result.asked.length === 1, '第一步取消、无效或超时不会进入信任确认')
  }

  const { UiRequests, remoteNeedsDesktop } = await compile('src/main/ui-requests.ts', { packages: 'external' })
  const ui = new UiRequests({ push() {}, respondToPi: () => false })
  const ask = (request) => ui.requestHostUi({ method: 'select', purpose: 'approval', ...request })
  let saved = false
  const start = () => askPackageConsent({ ...demo, trusted: false, ask, allowTrust: async () => { saved = true; return { ok: true } } })
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  try {
    const result = start()
    const first = ui.pendingUiRequests()[0]
    ok(first.packageConsentIds[1] === 'allow' && remoteNeedsDesktop(first), '真实请求保留安装选项标识，无法区分点击和文本的远端须回到桌面确认')
    ok(!(await ui.answerUiRemotely(first.id, { value: first.options[1] })).ok, '远端同名回复不能放行或结束请求')
    await ui.respondUi({ id: first.id, ...optionClickAnswer(first, 1, 1) })
    await Promise.resolve()
    const second = ui.pendingUiRequests()[0]
    ok(second.id !== first.id && second.packageConsentIds[1] === 'trust', '信任卡使用独立请求和选项标识')
    ok(optionClickAnswer(second, 1, 2) === null, '双击的第二次点击不能确认下一张卡')
    await ui.answerUiRemotely(second.id, { cancelled: true })
    const late = await ui.respondUi({ id: second.id, ...optionClickAnswer(second, 1, 1) })
    ok(!late.ok && (await result) === 'deny' && !saved, '取消后迟到的确认不得写入信任')

    for (const action of ['answer', 'extend']) {
      const expired = start()
      const { id } = ui.pendingUiRequests()[0]
      const { deadline } = ui.startHostUiTimer(id)
      mock.timers.setTime(deadline)
      const stale = action === 'answer' ? await ui.respondUi({ id, value: 'allow', confirmed: true }) : ui.extendHostUi(id)
      ok(!stale.ok && (await expired) === 'deny' && !ui.pendingUiRequests().length, `截止后即使超时回调还没运行也不能${action === 'answer' ? '答复' : '续时'}`)
    }
  } finally {
    ui.cancelPending()
    mock.timers.reset()
  }
})
