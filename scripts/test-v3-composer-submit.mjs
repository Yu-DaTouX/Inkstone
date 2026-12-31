import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { bundleTest } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { installStoreGlobals, RENDERER_DEFINES, storeWindow } from './lib/session-test-fixtures.mjs'

await withTestDir('inkstone-composer-submit-', async (dir) => {
  const outfile = join(dir, 'submit.cjs')
  await bundleTest({
    stdin: {
      contents: `
        export const React = require('react')
        export { renderToStaticMarkup } from 'react-dom/server'
        export { I18nProvider } from './src/renderer/src/i18n'
        export { useStore } from './src/renderer/src/state/store'
        export { useComposerSubmitAdapter } from './src/renderer/src/t3/adapters/composer-submit'
        export { setComposerFormAnswer, setComposerQuestion } from './src/renderer/src/features/session/question-composer'
      `,
      resolveDir: process.cwd()
    },
    outfile, format: 'cjs', jsx: 'automatic', logLevel: 'silent', loader: { '.css': 'empty' }, define: RENDERER_DEFINES
  })
  const restore = installStoreGlobals()
  try {
    const calls = []
    const record = (name) => (...args) => { calls.push([name, ...args]) }
    globalThis.window = storeWindow({ stashImages: record('stashImages') })
    const { React, renderToStaticMarkup, I18nProvider, useStore, useComposerSubmitAdapter, setComposerFormAnswer, setComposerQuestion } = createRequire(import.meta.url)(outfile)
    // SSR 用本次测试的 store 快照，包含没有提供 getServerSnapshot 的模型探测 hook。
    const sync = React.useSyncExternalStore
    React.useSyncExternalStore = (subscribe, get) => sync(subscribe, get, get)

    {
      const before = useStore.getState()
      const selecting = Promise.withResolvers(), finish = Promise.withResolvers()
      const value = '!!git status'
      const sessions = ['A', 'B'].map(id => ({ id, path: `${id}.jsonl`, cwd: `C:/${id}`, scope: 'global' }))
      const runners = sessions.map(s => ({ id: `run-${s.id}`, runId: `run-${s.id}`, sessionId: s.id, sessionFile: s.path, generation: 1 }))
      const executed = []
      Object.assign(window.yan, {
        peekSession: async path => ({ sessionId: path[0], messages: [{ id: path, role: 'user', text: path }], truncated: 0, total: 1 }),
        selectSession: async ({ sessionId }) => {
          if (sessionId === 'A') { selecting.resolve(); await finish.promise }
          return { ok: true, sessionId, runId: `run-${sessionId}` }
        },
        runBash: async (cmd, options, target) => { executed.push([cmd, target.sessionId]); return { ok: true } }
      })
      useStore.setState({ sessions, runners, syncRunners: async () => {}, reloadCommands: async () => {}, reloadModels: async () => {} })
      for (const s of sessions) before.setSessionDraft(value, s.id)
      const opening = before.switchSession('A.jsonl')
      await Promise.race([selecting.promise, opening])
      let adapter
      function Capture() {
        adapter = useComposerSubmitAdapter({ value, clearText: record('clear'), restoreText: record('restore'), focusComposer() {}, onMoved() {} })
        return null
      }
      renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Capture)))
      assert.equal(useStore.getState().peekedSessionId, 'A')
      const pending = adapter.submit('steer')
      await before.switchSession('B.jsonl')
      assert.equal(useStore.getState().sessionRuntimes.B.draft, value, '两个项目恰好留有同一条命令')
      finish.resolve()
      await Promise.all([opening, pending])
      assert.deepEqual(executed, [], '不能因为草稿文字相同就把 A 的命令交给 B 的实例')
      useStore.setState(before, true)
    }

    const attachments = [
      { id: 'img', kind: 'image', mimeType: 'image/png', data: 'private-image' },
      { id: 'file', kind: 'file', path: 'C:/fixture/private.txt' }
    ]
    async function submit(value, { session, question = false, editDuringActivation, activate = true, files = attachments, runBash = record('bash') } = {}) {
      calls.length = 0
      const ports = { value, clearText: record('clear'), restoreText: record('restore'), focusComposer: record('focus'), onMoved: record('moved') }
      useStore.setState({
        session: { sessionId: 'a', model: { provider: 'fixture' }, ...session },
        models: [], commands: [], runners: [], attachments: files,
        uiRequests: question ? [question === true ? { id: 'question', method: 'input' } : question] : [],
        ensureActivated: async () => {
          calls.push(['activate'])
          if (editDuringActivation) ports.value = editDuringActivation
          return activate
        },
        runBash, notify: record('notify'), answerUi: record('answer'), holdSend: record('hold'),
        dropSentAttachments: record('drop'), clearAttachments: record('clearAttachments'),
        send: async (...args) => { calls.push(['send', ...args]); return true }
      })
      setComposerQuestion(question ? 'question' : null)
      let adapter
      function Capture() {
        adapter = useComposerSubmitAdapter(ports)
        return null
      }
      renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Capture)))
      assert.equal(adapter.sendDisabledReason, null, value)
      await adapter.submit('steer')
      return calls.map(([name]) => name)
    }

    for (const command of ['./工具.sh 参数', '{ echo hello; }', 'npm test', '"C:/我的 目录/脚本.exe" 参数']) {
      assert.deepEqual(await submit(`!!${command}`), ['activate', 'clear', 'bash'], command)
      assert.deepEqual(calls.at(-1), ['bash', command, { excludeFromContext: true }])
      assert.equal(useStore.getState().attachments, attachments)
    }
    for (const value of ['!!', '!!好的，继续', '!!ls桌面', '!!{ echo hello', '!!{\n  "note": "private"\n}']) {
      assert.deepEqual(await submit(value), ['notify', 'focus'], value)
      assert.match(calls[0][2], /!!/)
      assert.equal(useStore.getState().attachments, attachments)
    }
    for (const options of [
      { session: { isCompacting: true } }, { session: { isStreaming: true } }, { question: true },
      { session: { model: { provider: 'antigravity', input: ['text'] } } }, { session: { model: { provider: 'unknown' } } }
    ]) {
      assert.deepEqual(await submit('!!./工具.sh 参数', options), ['activate', 'clear', 'bash'])
      assert.deepEqual(await submit('!!未确认', options), ['notify', 'focus'])
    }
    assert.deepEqual(await submit('!!npm test', { activate: false }), ['activate', 'notify'])
    assert.deepEqual(await submit('!!npm test', { editDuringActivation: '新的草稿' }), ['activate', 'notify'])
    assert.deepEqual(await submit('!!npm test', { editDuringActivation: '!!other' }), ['activate', 'notify'])
    assert.deepEqual(await submit('!git status'), ['activate', 'clear', 'bash'])
    assert.deepEqual(calls.at(-1), ['bash', 'git status', undefined])
    for (const value of ['!!!急：请帮我', '!好的', '!ls桌面', '!./工具.sh 参数']) {
      assert.deepEqual(await submit(value, { files: [] }), ['send', 'clear', 'drop'], value)
      assert.equal(calls[0][1], value)
    }
    // 只在卡片上勾了选项、输入框没写字：照样交给表单提交；普通问题空着回车什么也不做
    const typed = []
    const release = setComposerFormAnswer('question', (text) => { typed.push(text); return true })
    const form = { id: 'question', method: 'input', form: [{ name: 'keys', label: '按键', kind: 'multi', options: ['甲', '乙'] }] }
    assert.deepEqual(await submit('', { question: form, files: [] }), [])
    assert.deepEqual(typed, [''])
    assert.deepEqual(await submit('  ', { question: true, files: [] }), [])
    assert.deepEqual(typed, [''])
    release()

    const response = Promise.withResolvers()
    const started = Promise.withResolvers()
    let text = '会话 A 的回答'
    useStore.setState({
      session: { sessionId: 'a', model: { provider: 'fixture' } },
      uiRequests: [{ id: 'ask-a', method: 'input' }],
      answerUi: async () => { started.resolve(); return response.promise }
    })
    setComposerQuestion('ask-a')
    let answering
    function QuestionComposer() {
      answering = useComposerSubmitAdapter({
        get value() { return text },
        clearText: () => { text = '' }, restoreText: value => { text = value },
        focusComposer() {}, onMoved() {}
      })
      return null
    }
    renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(QuestionComposer)))
    const pending = answering.submit('steer')
    await started.promise
    setComposerQuestion(null)
    useStore.setState({ session: { sessionId: 'b' }, uiRequests: [] })
    text = '会话 B 的新草稿'
    response.resolve(true)
    await pending
    assert.equal(text, '会话 B 的新草稿', '旧会话的提问应答完成后不能清掉当前输入框')

    {
      const started = Promise.withResolvers(), result = Promise.withResolvers()
      const pending = submit('!!git status', { runBash: () => { started.resolve(); return result.promise } })
      await Promise.race([started.promise, pending])
      assert.deepEqual(calls, [['activate'], ['clear']])
      const own = { id: 'b-file', kind: 'file', path: 'C:/fixture/b.txt' }
      useStore.setState({ session: { sessionId: 'b' }, attachments: [own] })
      result.resolve({ ok: false, error: 'fixture failure' })
      await pending
      assert.deepEqual({ files: useStore.getState().attachments.map(file => file.id), restored: calls.filter(([name]) => name === 'restore') },
        { files: ['b-file'], restored: [] }, 'A 本地命令失败时，不能把命令和附件恢复到 B 的编辑器')
    }
    console.log('提交适配器：只勾选项也能提交表单题，!! 本地执行、歧义留稿、附件隔离、激活期间改稿与普通消息分流通过')
  } finally {
    restore()
  }
})
