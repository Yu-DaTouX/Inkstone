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
        export { parseQuestionAnswers, QUESTION_PLAIN_KEY } from './src/shared/question-form'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const relay = { host: null, clients: new Map(), next: 1 }
  class HostSocket {
    readyState = 0
    listeners = {}
    constructor(url) { this.url = url; relay.host = this; setTimeout(() => { this.readyState = 1; this.emit('open', {}) }, 0) }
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

      const handlers = {
        async snapshot() { return { activeSessionId: 's1', sessions: [{ id: 's1', title: '审批测试', updatedAt: Date.now(), messageCount: 1 }] } },
        async history() { return { ok: true, data: { messages: [] } } },
        async command() { return { ok: true } },
        async questions() { return [...pendingApprovals.values()].map((e) => e.q) },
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
      const server = new D.RemoteServer({ host: '127.0.0.1', port: 0, devices, handlers, relayToken })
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
        await client.answer('ui-form-1', { value: formPayload })
        const submitted = questionDecisions.at(-1)
        const parsed = D.parseQuestionAnswers(formFields, submitted.answer.value)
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

        W.RelayTunnel.closeAll()
      } finally {
        bridge.stop()
        await server.stop()
      }
    })
  } finally {
    globalThis.WebSocket = prevWs
  }
})
