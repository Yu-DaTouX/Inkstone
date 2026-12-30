import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const D = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/main/relay-bridge/index'
        export { RemoteServer } from './src/main/remote-server'
        export { RemoteDeviceStore } from './src/main/remote-devices'
        export { remoteApprovalQuestion, applyHumanApproval } from './src/main/remote-approval'
        export { parseQuestionAnswers, separateSecrets, QUESTION_PLAIN_KEY } from './src/shared/question-form'
        export { remoteUiQuestion, deliverProtectedAnswer } from './src/main/remote-protected-question'
        export { projectPreferences } from './src/shared/remote-preferences'
        export { UiRequests } from './src/main/ui-requests'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const relay = { host: null, clients: new Map(), next: 1 }
  class HostSocket {
    readyState = 0
    listeners = {}
    constructor(url) {
      if (url.includes('/v1/join/')) return new globalThis.WebSocket(url)
      this.url = url; relay.host = this
      setTimeout(() => { this.readyState = 1; this.emit('open', {}) }, 0)
    }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn) }
    emit(type, ev) { for (const fn of this.listeners[type] ?? []) fn(ev) }
    send(text) {
      if (text === 'ping') return this.emit('message', { data: 'pong' })
      const msg = JSON.parse(text)
      const c = relay.clients.get(msg.c)
      if (!c) return
      if (msg.t === 'msg') setTimeout(() => c.onmessage?.({ data: msg.d }), 0)
      if (msg.t === 'kick') { relay.clients.delete(msg.c); setTimeout(() => c.onclose?.({ code: 1000 }), 0) }
    }
    close() { this.readyState = 3 }
  }
  const prevWs = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url
      this.id = relay.next++
      relay.clients.set(this.id, this)
      setTimeout(() => {
        relay.host.emit('message', { data: JSON.stringify({ t: 'open', c: this.id }) })
        this.onopen?.({})
      }, 0)
    }
    addEventListener(type, fn) { this['on' + type] = fn }
    send(text) { relay.host.emit('message', { data: JSON.stringify({ t: 'msg', c: this.id, d: text }) }) }
    close() { if (relay.clients.delete(this.id)) relay.host.emit('message', { data: JSON.stringify({ t: 'close', c: this.id }) }) }
  }

  try {
    const W = await importTestBundle({
      stdin: {
        contents: `
          export { parsePairingPayload, RelayTunnel } from './src/web-remote/src/api/tunnel'
          export { pairViaPayload, RemoteClient } from './src/web-remote/src/api/client'
        `,
        resolveDir: process.cwd(),
        loader: 'ts'
      },
      alias: { '@shared': `${process.cwd()}/src/shared` }
    })

    await withTestDir('inkstone-web-approval-q-', async (dataDir) => {
      const devices = new D.RemoteDeviceStore(dataDir)
      const pendingApprovals = new Map()
      const approvalDecisions = []
      const questionDecisions = []

      const makeApproval = (id, opts = {}) => {
        const req = {
          id,
          sessionId: 's1',
          runId: 'r1',
          kind: 'bash',
          tool: 'bash',
          title: '危险命令确认',
          detail: opts.detail ?? 'git push --force origin main',
          reasons: ['强制推送'],
          cwd: 'E:/pi-desktop',
          sessionGrant: true,
          createdAt: Date.now(),
          expiresAt: opts.expiresAt ?? Date.now() + 60_000
        }
        const q = D.remoteApprovalQuestion(req)
        pendingApprovals.set(q.id, { req, q })
        return q
      }

      const formFields = [
        { name: 'env', label: '目标环境', kind: 'choice', options: [{ label: 'staging' }, { label: 'prod' }] },
        { name: 'checks', label: '附加项', kind: 'multi', options: [{ label: 'lint' }, { label: 'test' }, { label: 'build' }] },
        { name: 'retries', label: '重试次数', kind: 'number', min: 0, max: 5 },
        { name: 'ratio', label: '灰度比例', kind: 'range', min: 10, max: 100, step: 10 },
        { name: 'releaseDate', label: '发布日期', kind: 'date' },
        { name: 'apiToken', label: '部署令牌', kind: 'secret' }
      ]

      const ui = new D.UiRequests({ push() {}, respondToPi: async () => false })
      const prefs = { permissionMode: 'danger', guardOutsideWrites: true, projects: [{ cwd: 'private' }] }
      const handlers = {
        async preferences(change) {
          if (change) prefs[change.key] = change.value
          return { ok: true, data: D.projectPreferences(prefs) }
        },
        async protectedAnswer(answer) {
          const request = ui.pendingUiRequests().find(r => r.id === answer.questionId)
          if (!request) return { ok: false, status: 409, code: 'question_not_pending' }
          return D.deliverProtectedAnswer(request, 's1', answer, ui.respondUi.bind(ui))
        },
        async snapshot() { return { activeSessionId: 's1', sessions: [{ id: 's1', title: '审批测试', updatedAt: Date.now(), messageCount: 1 }] } },
        async history() { return { ok: true, data: { messages: [] } } },
        async command() { return { ok: true } },
        async questions() { return [...pendingApprovals.values()].map((e) => e.q).concat(ui.pendingUiRequests().map(r => D.remoteUiQuestion(r, 's1', 'r1'))) },
        async humanApproval(questionId, answer) {
          const entry = pendingApprovals.get(questionId)
          return D.applyHumanApproval(entry?.q, answer, (confirmed) => {
            pendingApprovals.delete(questionId)
            approvalDecisions.push({ questionId, confirmed, scope: confirmed ? (answer.scope ?? 'once') : 'deny' })
            return true
          })
        },
        async answer(questionId, answer) {
          questionDecisions.push({ questionId, answer })
          return { ok: true, data: { questionId } }
        }
      }

      const relayToken = 'approval-q-test-token-0123456789'
      const serverOptions = { host: '127.0.0.1', port: 0, devices, handlers, relayToken }
      const server = new D.RemoteServer(serverOptions)
      await server.start()
      const bridge = new D.RelayBridge(dataDir, {
        target: () => ({ host: '127.0.0.1', port: server.info.port, relayToken }),
        startYanPairing: () => devices.startPairing(),
        WebSocket: HostSocket
      })

      try {
        await bridge.apply({ enabled: true, url: 'https://relay.example.test' })
        await new Promise((r) => setTimeout(r, 20))
        const { link } = await bridge.pairLink('phone', [], 'https://relay.example.test/r/')
        const conn = await W.pairViaPayload(W.parsePairingPayload(link), 'iPhone Safari')
        const client = new W.RemoteClient(conn)
        serverOptions.devices = new D.RemoteDeviceStore(dataDir)
        ok((await client.preferences()).permissionMode === 'danger', '重新从磁盘加载既有配对设备后可直接读取设置，无需重新配对')

        // 1. Allow once
        const q1 = makeApproval('a1')
        await client.approve(q1, true)
        ok(approvalDecisions.at(-1)?.scope === 'once' && approvalDecisions.at(-1)?.confirmed === true, '审批「允许这一次」经摘要校验通过')

        // 2. Allow session
        const q2 = makeApproval('a2')
        await client.approve(q2, true, 'session')
        ok(approvalDecisions.at(-1)?.scope === 'session' && approvalDecisions.at(-1)?.confirmed === true, '审批「本会话允许」传递 scope=session 通过')

        // 3. Deny
        const q3 = makeApproval('a3')
        await client.approve(q3, false)
        ok(approvalDecisions.at(-1)?.scope === 'deny' && approvalDecisions.at(-1)?.confirmed === false, '审批「拒绝」正确送达 deny')

        // 4. Tampered digest rejected with 409 approval_changed
        const q4 = makeApproval('a4')
        let err4 = null
        try {
          await client.approve({ ...q4, approvalDigest: '0'.repeat(64) }, true)
        } catch (e) { err4 = e }
        ok(err4 && err4.status === 409 && err4.code === 'approval_changed', '摘要不匹配时后端返回 409 approval_changed')

        // 5. Expired approval rejected with 409 approval_expired
        const q5 = makeApproval('a5', { expiresAt: Date.now() - 1000 })
        let err5 = null
        try {
          await client.approve(q5, true)
        } catch (e) { err5 = e }
        ok(err5 && err5.status === 409 && err5.code === 'approval_expired', '过期审批返回 409 approval_expired')

        // 6. Standard question answers (select / confirm / cancel)
        await client.answer('ui-1', { value: '方案 A' })
        await client.answer('ui-2', { confirmed: true })
        await client.answer('ui-3', { cancelled: true })
        ok(questionDecisions.length === 3 && questionDecisions[0].answer.value === '方案 A' && questionDecisions[2].answer.cancelled === true, '普通提问卡（选项/确认/关闭）正确送达')

        // 7. Structured multi-field form answer round-trip with parseQuestionAnswers
        const formPayload = JSON.stringify({
          env: 'staging',
          checks: ['lint', 'test'],
          retries: 3,
          ratio: 50,
          releaseDate: '2026-12-15',
          apiToken: 'tok_live_secret_xyz'
        })
        const next = async () => (await client.questions()).questions.find(q => q.protectedKind)
        const rejected = async (task, status) => {
          try { await task } catch (error) { return error.status === status }
          return false
        }
        const form = ui.requestHostUi({ method: 'input', message: '部署', form: formFields, timeout: 30_000 })
        const question = await next()
        const reply = { kind: 'input', value: formPayload }
        ok(await rejected(client.protectedAnswer({ ...question, sessionId: 'other' }, reply), 409), '不能串会话填写敏感表单')
        ok(await rejected(client.protectedAnswer({ ...question, approvalDigest: '0'.repeat(64) }, reply), 409), '问题内容变更时拒绝提交')
        ok(!(await ui.answerUiRemotely(question.id, { value: formPayload })).ok, '普通回答不能填写敏感表单')
        const receipt = await client.protectedAnswer(question, reply)
        const submitted = await form
        ok(!JSON.stringify(receipt).includes('tok_live') && questionDecisions.length === 3, '敏感值不进入回执或普通回答通道')
        ok(await rejected(client.protectedAnswer(question, reply), 409), '同一张卡不能重复提交')
        const parsed = D.parseQuestionAnswers(formFields, submitted.value)
        const separated = D.separateSecrets(formFields, parsed, submitted.value)
        ok(separated.secrets.YAN_SECRET_APITOKEN === parsed.apiToken && !JSON.stringify(separated.answers).includes('tok_live'), '密钥仍由宿主分离，不进可见回答')
        ok(
          parsed &&
          parsed.env === 'staging' &&
          Array.isArray(parsed.checks) && parsed.checks.length === 2 &&
          parsed.retries === 3 &&
          parsed.ratio === 50 &&
          parsed.releaseDate === '2026-12-15' &&
          parsed.apiToken === 'tok_live_secret_xyz',
          '结构化多字段提问卡 JSON 与桌面端 parseQuestionAnswers 100% 兼容'
        )

        for (const id of ['allow', 'trust']) {
          const card = ui.requestHostUi({ method: 'select', purpose: 'approval', options: ['拒绝', '同意'], packageConsentIds: ['deny', id], message: id, timeout: 30_000 })
          const q = await next()
          ok(q.protectedKind === 'package' && !q.packageConsentIds, '客户端只获得显示文字与卡片摘要')
          ok(!(await ui.answerUiRemotely(q.id, { value: '同意' })).ok, '手打同名选项不能授权')
          ok(await rejected(client.protectedAnswer(q, { kind: 'package', index: 1 }), 400), '选择必须显式确认')
          ok(await rejected(client.protectedAnswer(q, { kind: 'package', index: 8, confirmed: true }), 400), '越界选项被拒绝')
          await client.protectedAnswer(q, { kind: 'package', index: 1, confirmed: true })
          const response = await card
          ok(response.confirmed === true && response.value === id, '安装与信任分别绑定各自卡片的选项 ID')
        }

        const input = ui.requestHostUi({ method: 'input', message: '输入', sensitive: true, timeout: 30_000 })
        const sensitive = await next()
        ok(await rejected(client.protectedAnswer(sensitive, { kind: 'input', value: 'fixture', confirmed: true }), 400), '敏感输入不能兼作确认')
        await client.protectedAnswer(sensitive, { kind: 'input', value: 'fixture' })
        ok((await input).value === 'fixture', '敏感输入框独立送达')
        const current = await client.preferences()
        ok(current.permissionMode === 'danger' && !('projects' in current), '已配对客户端只能读取投影后的设置')
        const change = { key: 'permissionMode', expected: 'danger', value: 'all' }
        ok(await rejected(client.preferences(change), 400), '放宽权限必须明确确认')
        ok(await rejected(client.preferences({ ...change, confirmed: true, guardAllowRoots: ['/'] }), 400), '不能夹带其他设置')
        ok(await rejected(client.preferences({ key: 'remoteAccess', value: true, expected: false }), 400), '不能开远程接入')
        ok((await client.preferences({ ...change, confirmed: true })).permissionMode === 'all', '明确确认后可切换权限')
        ok((await client.preferences({ key: 'permissionMode', expected: 'all', value: 'danger' })).permissionMode === 'danger', '收紧权限无需再次确认')
        await serverOptions.devices.revoke(conn.deviceId)
        ok(await rejected(client.preferences(), 401), '配对撤销后原设备不能再读取全局设置')
        W.RelayTunnel.closeAll()
      } finally {
        ui.cancelPending()
        bridge.stop()
        await server.stop()
      }
    })
  } finally {
    globalThis.WebSocket = prevWs
  }
})
