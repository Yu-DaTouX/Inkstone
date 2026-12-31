import './lib/test-isolate.mjs'
import { parseHTML } from 'linkedom'
import { act, createElement } from 'react'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { window } = parseHTML('<html><body><div id="app"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const { registerCapabilitiesIpc } = await compile('src/main/ipc/capabilities-ipc.ts', { electron: true, packages: 'external' })
  const channels = new Map()
  const skills = [{ id: 'local', title: 'A-private', origin: 'session' }, { id: 'common', title: 'shared', origin: 'user' }]
  const agent = {
    getState: () => ({ sessionId: 'A' }),
    capabilitySettingsSnapshot: async () => ({ skills: [...skills], servers: [], configWarning: false }),
    sessionSkillAction: async (action, title) => {
      const index = skills.findIndex(skill => skill.title === title)
      if (action === 'remove' && index >= 0) skills.splice(index, 1)
      return { ok: true }
    }
  }
  registerCapabilitiesIpc({ handle: (key, fn) => channels.set(key, fn) }, { currentAgent: () => agent, registry: () => null })
  window.yan = {
    piCustom: { stack: async cwd => ({ cwd }), listProfiles: async () => ({}) },
    capabilities: {
      snapshot: channels.get('yan:capabilities:settings'),
      sessionSkill: (action, name, expectedSessionId) => channels.get('yan:capabilities:sessionSkill')({ action, name, expectedSessionId })
    }
  }

  // 保留项目归属、技能分组和操作逻辑，替换外观、无关页块及确认框。
  const { SkillsPage } = await compile('src/renderer/src/features/settings/capabilities/SkillsPage.tsx', {
    jsx: 'automatic', packages: 'external', plugins: [{ name: 'skill-ui', setup(builder) {
      builder.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'react/jsx-runtime', external: true }))
      builder.onResolve({ filter: /\/(store|icons|kit|i18n|text|confirm|rows|InstructionsSection|PromptsSection|ExtensionsSection|CreateAssetDialog)$/ },
        () => ({ path: 'ui', namespace: 'fixture' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ resolveDir: process.cwd(), loader: 'tsx', contents: `
        export const useStore = Object.assign(selector => selector(window.view), { getState: () => window.view })
        export const useT = () => key => key, useCapsText = useT, fillCapsText = key => key
        export const useConfirm = () => async () => true
        export const IconAction = ({ testId, disabled, onClick }) => <button data-testid={testId} disabled={disabled} onClick={onClick} />
        export const Entry = ({ name, actions }) => <div>{name}{actions}</div>
        export const Panel = ({ children }) => <div>{children}</div>, Group = Panel, SubGroup = Panel
        export const Folder = () => null, RotateCw = Folder, FolderOpen = Folder, Pin = Folder, Plus = Folder, RefreshCw = Folder, Trash2 = Folder
        export const Button = Folder, SettingsSwitch = Folder, MainAction = Folder, ListSkeleton = Folder, Done = Folder, Empty = Folder, Warn = Panel
        export const ExtensionsSection = Folder, InstructionsSection = Folder, PromptsSection = Folder, CreateAssetDialog = Folder
      ` }))
    } }]
  })
  const runner = { runId: 'r1', sessionId: 'A', cwd: 'C:/A' }
  const preview = { sessionId: 'B', sessionFile: 'B.jsonl', cwd: 'C:/B' }
  window.view = {
    runners: [runner], activeRunnerId: 'r1', sessions: [{ id: 'B', path: 'B.jsonl', cwd: preview.cwd }],
    session: runner, peekedSessionId: null, peekedPath: null, pendingActivation: null
  }
  const app = document.getElementById('app')
  const root = createRoot(app)
  const render = () => act(async () => { root.render(createElement(SkillsPage)) })
  const remove = () => app.querySelector('[data-testid="caps-skill-remove"]')
  try {
    await render()
    ok(app.textContent.includes('A-private') && remove(), '活动会话可管理本会话技能', app.textContent)
    const blank = { ...runner, sessionId: ' ' }
    Object.assign(window.view, { session: blank, runners: [blank] })
    const snapshot = window.yan.capabilities.snapshot
    window.yan.capabilities.snapshot = async () => ({ skills, servers: [], configWarning: false })
    await render()
    ok(remove() && !remove().disabled, '模拟迟到快照仍有可用操作')
    await act(async () => { remove().click() })
    ok(!remove().disabled, '没有有效会话标识时不会把操作留在忙碌状态')
    window.yan.capabilities.snapshot = snapshot
    Object.assign(window.view, { session: null, pendingActivation: preview, peekedSessionId: 'B', peekedPath: preview.sessionFile })
    await render()
    ok(app.querySelector('[data-testid="caps-project"]').textContent === 'B' && app.textContent.includes('shared'), '预览 B 仍显示通用技能', app.textContent)
    const wrong = await window.yan.capabilities.snapshot('B')
    ok(!wrong.skills.some(skill => skill.origin === 'session'), '主进程拒绝返回错配会话的技能')
    ok(!(await window.yan.capabilities.sessionSkill('remove', 'A-private', 'B')).ok, '主进程拒绝错配会话的移除请求')
    const exposed = app.textContent.includes('A-private')
    await act(async () => { remove()?.click() })
    const remained = skills.some(skill => skill.title === 'A-private')
    ok(!exposed && remained, '预览 B 不能显示或移除 A 的会话技能', JSON.stringify({ exposed, remained }))
  } finally {
    await act(async () => root.unmount())
  }
})
