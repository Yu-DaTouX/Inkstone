import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { askPackageConsent } = await compile('src/main/capabilities/package-consent.ts', { external: ['electron'] })
  const run = async ({ answers, trusted = false, trustOk = true }) => {
    const asked = []
    const trustCalls = []
    const choice = await askPackageConsent({
      title: 'pi-demo', source: 'npm:pi-demo@1.0.0', projectId: 'p', cwd: '/work/demo', digest: 'abcdef0123456789', trusted,
      ask: async (request) => {
        asked.push(request)
        const next = answers.shift()
        if (next instanceof Error) throw next
        return next === undefined ? { cancelled: true } : { value: request.options[next] ?? next }
      },
      allowTrust: async (cwd) => { trustCalls.push(cwd); return trustOk ? { ok: true } : { ok: false, error: 'disk' } }
    })
    return { choice, asked, trustCalls }
  }
  const trustedAllow = await run({ answers: [0], trusted: true })
  ok(trustedAllow.choice === 'allow' && trustedAllow.asked.length === 1 && trustedAllow.trustCalls.length === 0, '已信任的项目只问一步，默认不跑安装脚本')
  ok(/读写你的文件、联网/.test(trustedAllow.asked[0].message) && trustedAllow.asked[0].options.length === 3, '第一步一句话说清后果，安装脚本是单独的高级选项')
  const scripts = await run({ answers: [2], trusted: true })
  ok(scripts.choice === 'allow-with-lifecycle-scripts', '选高级项才允许安装脚本')
  const untrusted = await run({ answers: [0, 0] })
  ok(untrusted.choice === 'allow' && untrusted.asked.length === 2 && /信任项目/.test(untrusted.asked[1].title) && untrusted.trustCalls[0] === '/work/demo', '未信任的项目第二步单独确认信任，确认后才写信任')
  const refuseTrust = await run({ answers: [0, 1] })
  ok(refuseTrust.choice === 'deny' && refuseTrust.trustCalls.length === 0, '不信任项目就不装，也不写信任')
  const trustFails = await run({ answers: [0, 0], trustOk: false })
  ok(trustFails.choice === 'deny', '写信任失败时不装')
  const denied = await run({ answers: [1] })
  ok(denied.choice === 'deny' && denied.asked.length === 1, '拒绝时不再问信任')
  const typed = await run({ answers: ['换个包吧'] })
  ok(typed.choice === 'deny', '自己打字回复算不装')
  const timeout = await run({ answers: [new Error('question_timeout')] })
  ok(timeout.choice === 'deny', '超时或出错算不装')
})
