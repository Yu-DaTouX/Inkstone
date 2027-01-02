import { runSuite } from './lib/test-suite.mjs'
import { parseHTML } from 'linkedom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

await runSuite(import.meta.url, async (ok, compile) => {
  const stubs = {
    '../../i18n': "export const useI18n = () => ({ lang: 'en-US', t: key => key }), translate = (_lang, key) => key",
    '../../i18n/ui-text': 'export const uiText = key => key',
    '../../state/store': 'export const useStore = pick => pick(window.fixture); useStore.getState = () => window.fixture',
    '../../ui': 'export const Badge = p => p.children, Notice = Badge, Spinner = () => null',
    '../../ui-coss/button': "import React from 'react'; export const Button = p => React.createElement('button', p, p.children)",
    '../../ui-coss/form-dialogs': "import React from 'react'; export const FormDialogBody = p => p.children, FormDialogFooter = FormDialogBody, FormDialog = p => React.createElement(React.Fragment, null, p.title, p.children)",
    './rewind-dialog.css': ''
  }
  const { RewindDialogV3 } = await compile('src/renderer/src/features/session/RewindDialogV3.tsx', {
    packages: 'external', jsx: 'automatic',
    plugins: [{ name: 'rewind-ui', setup(build) {
      build.onResolve({ filter: /.*/ }, args => args.path in stubs ? { path: args.path, namespace: 'stub' } : null)
      build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: stubs[path], resolveDir: process.cwd() }))
    } }]
  })
  const listeners = new Set()
  globalThis.__rewindSubscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
  const store = globalThis.__rewindStore = { peekedSessionId: 'old', peekedPath: 'C:/old.jsonl', session: null, checkpoints: [], calls: [],
    ensureActivated: async () => true, notify: (_type, text) => store.calls.push(text), refreshCheckpoints: async (view) => { store.calls.push(`${view.sessionId}@${view.sessionFile}`) } }
  const { activateForRewind, needsActivation } = await compile('src/renderer/src/features/session/rewind-actions.ts', {
    plugins: [{ name: 'rewind-store', setup(build) {
      const map = { ...stubs, '../../state/store': 'export const useStore = { getState: () => globalThis.__rewindStore, subscribe: globalThis.__rewindSubscribe }' }
      build.onResolve({ filter: /.*/ }, args => args.path in map ? { path: args.path, namespace: 'stub' } : null)
      build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: map[path] }))
    } }]
  })
  const change = patch => { Object.assign(store, patch); for (const fn of [...listeners]) fn() }
  const activating = async patch => { const result = activateForRewind(); await new Promise(setImmediate); change(patch); return result }
  globalThis.window = globalThis
  ok(await activating({ peekedSessionId: null, peekedPath: null, session: { sessionId: 'old', conversationId: 'chat', sessionFile: 'C:/old.jsonl' } }) === 'chat' && store.calls.join() === 'chat@C:/old.jsonl' && !listeners.size, '没激活的旧会话等后台就绪并读到它自己的存档后才放行')
  Object.assign(store, { peekedSessionId: 'old', peekedPath: 'C:/old.jsonl', session: null, calls: [] })
  ok(await activating({ peekedSessionId: 'other', peekedPath: 'C:/other.jsonl', session: { sessionId: 'other' } }) === null && !store.calls.length && !listeners.size, '等待时切到别的会话就作罢')
  store.ensureActivated = async () => false
  ok(await activateForRewind() === null, '激活失败不打开弹窗')
  ok(needsActivation(null) && !needsActivation('old'), '已经激活的会话不用再激活')
  store.pendingActivation = { sessionId: 'old' }
  ok(needsActivation('old'), '切过去只换了画面的会话要先激活，不然会去上一个会话里找存档')
  store.pendingActivation = null
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.getElementById('root'))
  const button = name => document.querySelector(`[data-testid="rewind-${name}"]`)
  const click = name => act(async () => button(name).click())
  const render = () => act(async () => root.render(React.createElement(RewindDialogV3, { ownerKey: 'fixture', active: true })))
  const shown = key => document.body.textContent.includes(key)
  const attempts = []
  const restore = async (recordId, result) => {
    window.fixture = { rewind: { recordId, preview: 'fixture' }, closeRewind() {} }
    window.yan = { checkpoints: {
      preview: async () => ({ ok: true, total: 1, changes: [{ path: 'a', status: 'M' }] }),
      restore: async () => ({ restored: 0, ...result }),
      undo: async (id) => {
        attempts.push(id)
        if (attempts.length === 1) return { ok: false, restored: 0, undoId: 'other' }
        if (attempts.length === 2) throw new Error('temporary IPC failure')
        return { ok: true, restored: 1 }
      }
    } }
    await render()
    await click('confirm')
  }

  const row = (id, parentId, role) => ({ parentId, entry: { id, parentId, type: 'message', message: { role } } })
  const marker = (id, parentId) => ({ parentId, entry: { id, parentId, type: 'custom', customType: 'inkstone.branch-selection' } })
  const openChat = async ({ preview, treeError, recordId = 'checkpoint', entryId = 'question', leafId = 'old', original = row('old', 'question', 'assistant'), receipts = [] } = {}) => {
    const calls = []
    const tree = [row('root', null, 'user'), row('before', 'root', 'assistant'), row('question', 'before', 'user'), original, row('sibling', 'before', 'user')]
    window.fixture = {
      rewind: { entryId, recordId, preview: 'fixture', composerText: 'draft' },
      session: { sessionId: 'session' }, runners: [], sessionRuntimes: {}, closeRewind() {},
      refreshSessions: async () => calls.push('refresh'), insertIntoComposer: text => calls.push(`insert:${text}`)
    }
    window.yan = {
      checkpoints: {
        preview: preview ?? (async () => ({ ok: true, total: 1, changes: [{ path: 'a', status: 'M' }] })),
        restore: async id => { calls.push(`restore:${id}`); return { ok: true, restored: 1, undoId: 'backup' } },
        undo: async id => { calls.push(`undo:${id}`); return { ok: true, restored: 1 } }
      },
      nativeSession: async request => {
        if (request.expectedSessionId !== 'session') throw new Error('wrong session')
        if (request.action === 'tree') {
          calls.push('tree')
          return treeError ? { ok: false, error: treeError } : { ok: true, tree, leafId }
        }
        calls.push(`${request.action}:${request.entryId}`)
        const next = receipts.shift()
        if (next instanceof Error) throw next
        const receipt = next ?? { ok: true, leafId: request.entryId === entryId ? tree.find(node => node.entry.id === entryId).parentId : request.entryId }
        if (receipt.ok && !receipt.cancelled) {
          leafId = `marker-${tree.length}`
          tree.push(marker(leafId, receipt.leafId))
        }
        return receipt
      }
    }
    await render()
    return calls
  }
  try {
    await restore('normal', { ok: true, undoId: 'saved' })
    ok(!!button('undo'), '成功回退仍可撤销')
    await restore('blocked', { ok: false, undoId: 'snapshot-only' })
    ok(!button('undo'), '有快照但安全检查中断，不可撤销')
    await restore('no-change', { ok: false, mayHaveChanged: false, undoId: 'unused' })
    ok(!button('undo'), '明确未变更时不显示撤销')
    await restore('no-id', { ok: false, mayHaveChanged: true })
    ok(!button('undo'), '无恢复 ID 时不显示操作')
    await restore('partial', { ok: false, mayHaveChanged: true, undoId: 'original' })
    ok(!!button('undo') && document.body.textContent.includes('rewind.failed'), '部分失败保留错误提示及撤销按钮')
    await click('undo')
    ok(!!button('undo'), '撤销失败仍可重试')
    await click('undo')
    ok(!!button('undo'), '撤销通信异常仍可重试')
    await click('undo')
    ok(attempts.join(',') === 'original,original,original', '重试始终使用回退前的快照 ID')
    ok(!button('undo') && document.body.textContent.includes('rewind.undone'), '撤销成功后隐藏操作')

    const kept = [{ path: 'out/later.txt', reason: 'later' }, { path: 'out/none.txt', reason: 'unsaved' }]
    const asked = []
    const told = () => document.querySelector('[role="status"]')?.textContent
    let back = { restored: 1, kept: [{ path: 'out/again.txt', reason: 'changed' }] }
    const openCard = async (preview, result) => {
      window.fixture = { rewind: { recordId: 'card', entryId: null, preview: 'fixture', turn: { files: ['out/a.txt'] } }, closeRewind() {} }
      window.yan = { checkpoints: {
        preview: async (...args) => { asked.push(args); return { ok: true, changes: [], ...preview } },
        restore: async (...args) => { asked.push(args); return { ok: true, undoId: 'back', ...result } },
        undo: async () => ({ ok: true, ...back })
      } }
      await render()
    }
    await openCard({ total: 0, kept })
    ok(shown('rewind.turnWillKeep') && shown('out/later.txt') && shown('rewind.keptUnsaved') && !shown('rewind.turnNothing') && button('confirm').disabled, '全都恢复不了时逐个写明原因，不说「不用恢复」')
    await openCard({ total: 0 })
    ok(shown('rewind.turnNothing') && shown('rewind.turnNote') && shown('rewind.turnTitle') && !shown('rewind.note'), '什么都没变时才说不用撤，说明写的是只撤这一轮')
    await openCard({ total: 1, folderMissing: true, changes: [{ path: 'a.txt', status: 'D' }] })
    ok(shown('rewind.note') && !shown('rewind.turnNote') && button('confirm').textContent === 'rewind.confirmFiles', '项目文件夹没了：说的是整个恢复')
    await openCard({ total: 2, changes: [{ path: 'out/a.txt', status: 'A' }, { path: 'lock.json', status: 'M', command: true }], kept: [...kept, { path: 'both.txt', reason: 'other' }] }, { restored: 1, kept })
    ok(shown('rewind.counts') && shown('out/a.txt') && shown('rewind.turnWillKeep') && shown('rewind.keptOther') && document.body.textContent.split('rewind.byCommand').length === 2, '动手之前列出会删的和不会恢复的，命令改的标出来')
    await click('confirm')
    ok(shown('rewind.turnDone') && shown('rewind.turnWasKept') && shown('out/none.txt') && button('undo').textContent === 'rewind.turnUndo' && JSON.stringify(asked.at(-1)) === '["card",{"files":["out/a.txt"]}]', '恢复完仍写明哪些没有恢复，并只撤卡片那一轮')
    await click('undo')
    ok(told() === 'rewind.turnUndonePart' && shown('out/again.txt') && !shown('out/none.txt'), '有文件没放回来：写明是哪些，不说和之前一样')
    for (const [result, key, why] of [
      [{ restored: 0, kept: [{ path: 'out/a.txt', reason: 'changed' }] }, 'rewind.turnUndoneNone', '一个都没放回来时直说'],
      [{ restored: 2 }, 'rewind.turnUndone', '全放回来了才说和之前一样']
    ]) {
      back = result
      await openCard({ total: 1, changes: [{ path: 'out/a.txt', status: 'A' }] }, { restored: 1 })
      await click('confirm')
      await click('undo')
      ok(told() === key, why, told())
    }
    await restore('whole', { ok: true, undoId: 'saved' })
    window.yan.checkpoints.undo = async () => ({ ok: true, restored: 1, kept: [{ path: 'out/a.txt', reason: 'changed' }] })
    await click('undo')
    ok(told() === 'rewind.undonePart' && shown('out/a.txt'), '从消息回去再撤销，有文件没恢复时也不说和之前一样')

    for (const preview of [async () => ({ ok: false, error: 'unreadable' }), async () => { throw new Error('unreadable') }]) {
      const calls = await openChat({ preview })
      ok(shown('unreadable') && !button('mode-both') && button('mode-files').disabled, '预览失败或抛错不再展示完整回退')
      ok(button('confirm').disabled && button('mode-chat').getAttribute('aria-checked') === 'false', '不能自动选择仅对话')
      await click('mode-chat')
      await click('confirm')
      ok(shown('rewind.doneChat') && calls.join() === 'tree,navigate:question,refresh,insert:draft', '明确选仅对话后才导航，不改文件')
    }
    const noCheckpoint = await openChat({ recordId: null })
    await click('confirm')
    ok(shown('rewind.doneChat') && noCheckpoint.join() === 'tree,navigate:question,refresh,insert:draft', '原本无检查点时仍可直接选择对话回退')
    const changingSession = await openChat()
    window.fixture.pendingActivation = { sessionId: 'session' }
    window.fixture.ensureActivated = async () => {
      window.fixture.session.sessionId = 'other'
      window.fixture.pendingActivation = null
      return true
    }
    await click('confirm')
    ok(shown('rewind.failed') && !changingSession.length, '激活切换到其他会话时，在读取树和改动文件前拒绝')
    for (const [reason, options] of [
      ['会话树加载失败', { treeError: 'unavailable' }], ['无原叶子', { leafId: null }], ['原叶子不存在', { leafId: 'missing' }],
      ['原叶子为用户消息', { original: row('old', 'question', 'user') }],
      ['原叶子为 custom_message', { original: { parentId: 'question', entry: { id: 'old', parentId: 'question', type: 'custom_message' } } }],
      ['目标不在当前分支', { entryId: 'sibling' }], ['目标不是用户消息', { entryId: 'before' }]
    ]) {
      const calls = await openChat(options)
      await click('confirm')
      ok(shown('rewind.failed') && calls.join() === 'tree' && !button('undo'), `${reason}：写文件和导航前拒绝`)
    }
    const { navigatePagerBranch } = await compile('src/renderer/src/features/session/branch-pager-model.ts')
    for (const receipt of [{ ok: true, cancelled: true, leafId: 'old' }, { ok: true, leafId: 'other' }, { ok: true }]) {
      const moved = await navigatePagerBranch(async () => receipt, 'session', 'old', 'failed')
      ok(!moved.ok && moved.error === 'failed', '普通翻页同样拒绝取消、错误叶子或缺失叶子')
    }
    for (const [reason, receipt] of [
      ['取消', { ok: true, cancelled: true, leafId: 'before' }], ['错误叶子', { ok: true, leafId: 'question' }],
      ['缺少叶子', { ok: true }], ['通信异常', new Error('IPC failure')]
    ]) {
      const calls = await openChat({ receipts: [receipt] })
      await click('confirm')
      ok(shown('rewind.failed') && !shown('rewind.done') && calls.join() === 'tree,restore:checkpoint,navigate:question', `${reason}：不报告成功、不回填草稿`)
      await click('undo')
      ok(calls.join() === 'tree,restore:checkpoint,navigate:question,undo:backup' && !shown('rewind.undone'), `${reason}：仅恢复文件，不盲跳旧分支或宣称对话已恢复`)
    }
    for (const [entryId, original] of [['question', marker('old', 'question')], ['root', row('old', 'question', 'assistant')]]) {
      const calls = await openChat({ entryId, original })
      await click('confirm')
      ok(shown('rewind.doneBoth') && calls.join() === `tree,restore:checkpoint,navigate:${entryId},refresh,insert:draft`, '验证逻辑父叶子，包括首句的 null')
      await click('undo')
      ok(shown('rewind.undone') && calls.slice(-4).join() === 'tree,navigate:old,refresh,undo:backup', '从持久化标记精确回到原叶子，原叶子本身也可以是 custom 标记')
    }
    const rootMissing = await openChat({ entryId: 'root', receipts: [{ ok: true }] })
    await click('confirm')
    ok(shown('rewind.failed') && !rootMissing.includes('insert:draft'), '缺失的回执叶子不等同于首句的显式 null')
    for (const receipt of [{ ok: true, cancelled: true, leafId: 'old' }, { ok: true, leafId: 'another' }]) {
      const calls = await openChat({ receipts: [null, receipt] })
      await click('confirm')
      await click('undo')
      ok(shown('rewind.failed') && !!button('undo-files') && calls.at(-1) === 'navigate:old', '撤销取消或错跳不算成功，保留单独恢复文件入口')
      await click('undo-files')
      ok(calls.at(-1) === 'undo:backup' && !shown('rewind.undone') && !button('undo-files'), '文件单独恢复后不误报对话已恢复')
      await click('undo')
      ok(calls.filter(call => call === 'undo:backup').length === 1 && (receipt.cancelled ? shown('rewind.undone') : calls.at(-1) === 'tree'), '重试不重复恢复文件，也不覆盖另一分支')
    }
    const switched = await openChat()
    await click('confirm')
    window.fixture.session.sessionId = 'other'
    await click('undo')
    ok(shown('rewind.failed') && switched.at(-1) === 'insert:draft', '撤销绑定原会话，切换后不得跳转或恢复文件')
  } finally {
    await act(async () => root.unmount())
  }
})
