import './lib/test-isolate.mjs'
import { importTestBundle, importTestFile as compile } from './lib/test-bundle.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'

let passed = 0
const pending = []
function check(name, fn) {
  pending.push(Promise.resolve(fn()).then(() => {
    passed += 1
    console.log(`  ✓ ${name}`)
  }))
}

await withTestDir('v3-aux-windows-', async (dir) => {
  const geometry = await compile('src/main/windows/geometry.ts', join(dir, 'geometry.mjs'))
  const state = await compile('src/main/windows/aux-state.ts', join(dir, 'state.mjs'))
  const submit = await compile('src/main/windows/quick-ask-submit.ts', join(dir, 'submit.mjs'))

  const area = { x: 0, y: 0, width: 1920, height: 1080 }

  console.log('geometry')
  check('快速提问无主窗口时工作区居中偏上', () => {
    const b = geometry.computeQuickAskBounds({ area, size: { width: 560, height: 160 } })
    assert.deepEqual(b, { x: 680, y: 230, width: 560, height: 160 })
  })
  check('快速提问贴主窗口水平居中', () => {
    const b = geometry.computeQuickAskBounds({ area, anchor: { x: 0, y: 0, width: 1000, height: 800 }, size: { width: 560, height: 160 } })
    assert.deepEqual(b, { x: 220, y: 160, width: 560, height: 160 })
  })
  check('主窗口拖到屏幕外时快速提问仍可见', () => {
    const b = geometry.computeQuickAskBounds({ area, anchor: { x: 1800, y: 1000, width: 400, height: 300 }, size: { width: 560, height: 160 } })
    assert.ok(b.x >= area.x && b.x + b.width <= area.x + area.width)
    assert.ok(b.y >= area.y && b.y + b.height <= area.y + area.height)
  })
  check('工作区小于窗口时至少贴左上', () => {
    const b = geometry.clampToArea({ x: -50, y: -50, width: 1200, height: 900 }, { x: 0, y: 0, width: 800, height: 600 })
    assert.deepEqual(b, { x: 0, y: 0, width: 800, height: 600 })
  })

  console.log('aux-state')
  check('快速提问：show / hide / 提交错误', () => {
    let s = state.INITIAL_QUICK_ASK_STATE
    s = state.quickAskReducer(s, { type: 'show' })
    assert.equal(s.visible, true)
    s = state.quickAskReducer(s, { type: 'submit-start' })
    assert.equal(s.submitting, true)
    s = state.quickAskReducer(s, { type: 'submit-error', code: 'send-failed', message: 'boom' })
    assert.equal(s.submitting, false)
    assert.equal(s.errorCode, 'send-failed')
    assert.equal(s.errorMessage, 'boom')
    s = state.quickAskReducer(s, { type: 'submit-ok' })
    assert.deepEqual(s, state.INITIAL_QUICK_ASK_STATE)
  })
  check('快速提问：隐藏再显示不会结束在途提交', () => {
    const s = state.quickAskReducer({ visible: true, submitting: true, errorCode: null, errorMessage: null }, { type: 'hide' })
    assert.equal(s.visible, false)
    assert.equal(state.quickAskReducer(s, { type: 'show' }).submitting, true)
  })
  check('校验：空问题 / 无当前会话 / 通过', () => {
    assert.equal(state.validateQuickAsk('   ', 'new', true), 'empty')
    assert.equal(state.validateQuickAsk('hi', 'current', false), 'no-current')
    assert.equal(state.validateQuickAsk('hi', 'current', true), null)
    assert.equal(state.validateQuickAsk('hi', 'new', false), null)
  })
  console.log('quick-ask-submit')
  const fake = (overrides = {}) => {
    const calls = []
    const agent = {
      sendQuickAsk: async (text) => {
        calls.push(`send:${text}`)
        return overrides.sendResult ?? { ok: true }
      },
      getState: () => overrides.state ?? { sessionId: 'sess-1', sessionFile: '/tmp/s.jsonl' }
    }
    return {
      calls,
      activeRunId: () => (overrides.activeRunId === undefined ? 'run-1' : overrides.activeRunId),
      agentOf: () => (overrides.agentAvailable === false ? null : agent),
      start: async () => {
        calls.push('start')
        return overrides.startResult ?? { ok: true }
      },
      createSession: async (opts) => {
        calls.push(`create:${opts.projectId ?? ''}`)
        return overrides.createResult ?? { ok: true, id: 'run-2' }
      },
      applyModel: async (_runId, model) => {
        calls.push(`model:${model.provider}:${model.id}`)
        return overrides.applyModelResult ?? { ok: true }
      }
    }
  }
  check('空问题直接拒绝', async () => {
    const res = await submit.submitQuickAsk(fake(), { prompt: '  ', target: 'new' })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'empty')
  })
  check('无当前会话时选当前会话被拒', async () => {
    const res = await submit.submitQuickAsk(fake({ activeRunId: null }), { prompt: 'hi', target: 'current' })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'no-current')
  })
  check('新会话：先 start 再 create 再 send', async () => {
    const deps = fake()
    const res = await submit.submitQuickAsk(deps, { prompt: ' 你好 ', target: 'new', projectId: 'p1' })
    assert.deepEqual(deps.calls, ['start', 'create:p1', 'send:你好'])
    assert.deepEqual(res, { ok: true, runId: 'run-2', sessionId: 'sess-1', sessionPath: '/tmp/s.jsonl' })
  })
  check('当前会话：不新建、直接 send', async () => {
    const deps = fake()
    const res = await submit.submitQuickAsk(deps, { prompt: 'hi', target: 'current', projectId: 'ignored' })
    assert.deepEqual(deps.calls, ['send:hi'])
    assert.equal(res.ok, true)
  })
  check('启动失败返回 start-failed，不继续建会话', async () => {
    const deps = fake({ startResult: { ok: false, error: 'pi down' } })
    const res = await submit.submitQuickAsk(deps, { prompt: 'hi', target: 'new' })
    assert.equal(res.code, 'start-failed')
    assert.equal(res.message, 'pi down')
    assert.deepEqual(deps.calls, ['start'])
  })
  check('发送失败返回 send-failed', async () => {
    const deps = fake({ sendResult: { ok: false, error: 'nope' } })
    const res = await submit.submitQuickAsk(deps, { prompt: 'hi', target: 'current' })
    assert.equal(res.code, 'send-failed')
  })
  check('选择模型时先切换模型再发送', async () => {
    const deps = fake()
    const res = await submit.submitQuickAsk(deps, { prompt: 'hi', target: 'current', model: { provider: 'openai', id: 'gpt-x' } })
    assert.deepEqual(deps.calls, ['model:openai:gpt-x', 'send:hi'])
    assert.equal(res.ok, true)
  })
  check('切换模型失败返回 model-failed，不发送', async () => {
    const deps = fake({ applyModelResult: { ok: false, error: 'no model' } })
    const res = await submit.submitQuickAsk(deps, { prompt: 'hi', target: 'current', model: { provider: 'p', id: 'm' } })
    assert.equal(res.code, 'model-failed')
    assert.deepEqual(deps.calls, ['model:p:m'])
  })
  const quickSettings = {
    cwd: 'E:/current-a',
    projects: [
      { id: 'pa', cwd: 'E:/current-a', archived: false },
      { id: 'pb', cwd: 'E:/project-b', archived: false },
      { id: 'old', cwd: 'E:/archived', archived: true }
    ]
  }
  check('快问新会话选了项目 B 时使用项目 B 的目录', () => {
    assert.deepEqual(submit.quickAskSessionTarget(quickSettings, 'pb'), { ok: true, cwd: 'E:/project-b', projectId: 'pb' })
  })
  check('快问新会话未选项目时沿用当前目录且不挂项目', () => {
    assert.deepEqual(submit.quickAskSessionTarget(quickSettings), { ok: true, cwd: 'E:/current-a' })
  })
  check('快问新会话选中的项目已归档或不存在时拒绝，不退回当前目录', () => {
    assert.equal(submit.quickAskSessionTarget(quickSettings, 'old').ok, false)
    assert.equal(submit.quickAskSessionTarget(quickSettings, 'missing').ok, false)
  })

  check('快速提问：主机响应前失焦或关闭后再打开不能重复发送，失败或成功后解锁', async () => {
    const { createAuxWindows } = await importTestBundle({
      entryPoints: ['src/main/windows/aux-controller.ts'],
      plugins: [testModulePlugin('aux-electron-stub', {
        namespace: 'aux-electron',
        imports: [[/^electron$/, 'electron']],
        load: () => ({ contents: `
          export const globalShortcut = {}
          export class BrowserWindow {
            events = {}
            sent = []
            webContents = {
              setZoomFactor() {}, isDestroyed: () => false,
              send: (_, message) => this.sent.push(message.payload)
            }
            on(name, handler) { this.events[name] = handler }
            setAlwaysOnTop() {} setBounds() {} focus() {} destroy() {}
            isVisible() { return this.visible }
            show() { this.visible = true }
            hide() { this.visible = false }
          }
        ` })
      })]
    })
    const payload = { prompt: 'hi', target: 'new' }
    const requests = []
    let win
    const aux = createAuxWindows({
      preloadPath: () => '', loadEntry: (w) => { win = w }, anchorBounds: () => undefined,
      workArea: () => area, zoomFactor: () => 1,
      submitQuickAsk: () => new Promise((resolve, reject) => requests.push({ resolve, reject }))
    })
    aux.showQuickAsk()
    const first = aux.submitQuickAsk(payload)
    win.events.blur()
    aux.showQuickAsk()
    assert.deepEqual(win.sent.at(-1), { kind: 'show', submitting: true })
    assert.equal((await aux.submitQuickAsk(payload)).code, 'unavailable')
    assert.equal(requests.length, 1)
    requests[0].reject(new Error('failed'))
    assert.equal((await first).ok, false)
    const second = aux.submitQuickAsk(payload)
    aux.hideQuickAsk()
    aux.showQuickAsk()
    assert.equal((await aux.submitQuickAsk(payload)).ok, false)
    assert.equal(requests.length, 2)
    requests[1].resolve({ ok: true })
    assert.equal((await second).ok, true)
    aux.showQuickAsk()
    assert.deepEqual(win.sent.at(-1), { kind: 'show', submitting: false })
    aux.dispose()
  })

  check('快速提问：隐藏超过空闲阈值自动销毁窗口，再次唤出重建', async () => {
    const prevSetTimeout = globalThis.setTimeout
    const prevClearTimeout = globalThis.clearTimeout
    const timers = new Map()
    let seq = 0
    globalThis.setTimeout = (fn) => {
      const id = ++seq
      timers.set(id, fn)
      return { id, unref() {} }
    }
    globalThis.clearTimeout = (handle) => {
      if (handle && typeof handle === 'object') timers.delete(handle.id)
    }
    try {
      const { createAuxWindows } = await importTestBundle({
        entryPoints: ['src/main/windows/aux-controller.ts'],
        plugins: [testModulePlugin('aux-electron-idle-stub', {
          namespace: 'aux-electron-idle',
          imports: [[/^electron$/, 'electron']],
          load: () => ({ contents: `
            export const globalShortcut = {}
            export class BrowserWindow {
              events = {}
              destroyed = 0
              visible = false
              webContents = {
                setZoomFactor() {}, isDestroyed: () => this.destroyed > 0,
                send() {}
              }
              on(name, handler) { this.events[name] = handler }
              setAlwaysOnTop() {} setBounds() {} focus() {}
              destroy() { this.destroyed += 1; this.visible = false }
              isVisible() { return this.visible }
              show() { this.visible = true }
              hide() { this.visible = false }
            }
          ` })
        })]
      })
      const created = []
      const aux = createAuxWindows({
        preloadPath: () => '', loadEntry: (w) => { created.push(w) }, anchorBounds: () => undefined,
        workArea: () => area, zoomFactor: () => 1,
        submitQuickAsk: async () => ({ ok: true })
      })
      aux.showQuickAsk()
      assert.equal(created.length, 1)
      aux.hideQuickAsk()
      assert.equal(timers.size, 1)
      for (const fn of [...timers.values()]) fn()
      assert.equal(created[0].destroyed, 1)
      aux.showQuickAsk()
      assert.equal(created.length, 2)
      aux.dispose()
    } finally {
      globalThis.setTimeout = prevSetTimeout
      globalThis.clearTimeout = prevClearTimeout
    }
  })
  await Promise.all(pending)
  console.log(`\nv3 辅助小窗：${passed} 项断言通过`)
})
