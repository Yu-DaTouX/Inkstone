import { runSuite } from './lib/test-suite.mjs'
import { parseHTML } from 'linkedom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

await runSuite(import.meta.url, async (ok, compile) => {
  const stubs = {
    '../../i18n': 'export const useT = () => key => key',
    '../../state/store': 'export const useStore = pick => pick(window.fixture)',
    '../../ui': 'export const Badge = p => p.children, Notice = Badge, Spinner = () => null',
    '../../ui-coss/button': "import React from 'react'; export const Button = p => React.createElement('button', p, p.children)",
    '../../ui-coss/form-dialogs': 'export const FormDialog = p => p.children, FormDialogBody = FormDialog, FormDialogFooter = FormDialog',
    './rewind-dialog.css': ''
  }
  const { RewindDialogV3 } = await compile('src/renderer/src/features/session/RewindDialogV3.tsx', {
    packages: 'external', jsx: 'automatic',
    plugins: [{ name: 'rewind-ui', setup(build) {
      build.onResolve({ filter: /.*/ }, args => args.path in stubs ? { path: args.path, namespace: 'stub' } : null)
      build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: stubs[path], resolveDir: process.cwd() }))
    } }]
  })
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.getElementById('root'))
  const button = name => document.querySelector(`[data-testid="rewind-${name}"]`)
  const click = name => act(async () => button(name).click())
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
    await act(async () => root.render(React.createElement(RewindDialogV3, { ownerKey: 'fixture', active: true })))
    await click('confirm')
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
  } finally {
    await act(async () => root.unmount())
  }
})
