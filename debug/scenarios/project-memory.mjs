import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { click, typeText } from '../lib/review-kit.mjs'

export const meta = { description: '全局记忆、新会话常驻预览、跨项目来源与原文定位、编辑锁定、范围切换及遗忘' }

const hash = value => createHash('sha256').update(value).digest('hex')

async function seed(box, project, other) {
  const path = join(box.dataDir, 'memory', hash('inkstone:global-memory:v1') + '.json')
  const book = JSON.parse(await readFile(path, 'utf8'))
  const quote = '只运行对应模块的测试，不要运行全量测试。'
  const session = async (owner, sessionId, title, prompt) => {
    const timestamp = new Date().toISOString()
    const bucket = `--${owner.cwd.replace(/[:\\/]/g, '-')}--`
    const file = join(bucket, `${timestamp.replace(/[:.]/g, '-')}_${sessionId}.jsonl`)
    const lines = [{ type: 'session', version: 3, id: sessionId, cwd: owner.cwd, timestamp },
      { type: 'session_info', id: 'info', parentId: null, name: title, timestamp },
      { type: 'message', id: 'u1', parentId: 'info', timestamp, message: { role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() } },
      { type: 'message', id: 'a1', parentId: 'u1', timestamp, message: { role: 'assistant', content: [{type:'text', text:'收到。'}], stopReason:'stop', provider:'fake', model:'fake-model', timestamp:Date.now()+1000 } }]
    await mkdir(join(box.sessionsDir, bucket), { recursive: true })
    await writeFile(join(box.sessionsDir, file), lines.map(l => JSON.stringify(l)).join('\n') + '\n')
    return { sessionId, projectId: owner.id, cwd: owner.cwd, file }
  }
  const source = await session(other, 'demo-build', '单测范围讨论', quote)
  const copy = await session(project, 'demo-copy', '界面用语讨论', '按钮文案要简洁。')
  const base = { version: 1, sessionId: source.sessionId, entryId: 'u1', pinned: false, updatedAt: Date.now(), source }
  const copied = { ...base, source: copy, sessionId: copy.sessionId, entryId: 'a1' }
  book.items = [
    { ...copied, id: 'p', kind: 'preference', scope: 'global', title: '回复语言', text: '和用户沟通一律使用中文。', anchors: [] },
    { ...copied, id: 'n', kind: 'note', scope: 'project', title: '界面用语', text: '面向用户的操作按钮使用简短的动词。', anchors: ['文案', 'button-copy'] },
    { ...base, id: 'e', kind: 'episode', title: '测试范围', text: '改动后按模块运行单测，全量检查需要单独确认。', anchors: ['test:unit'], model: 'fake/fake-model', refs: [{ id: 'u1', digest: hash('user: ' + quote) }] },
    { ...base, id: 'c', kind: 'checkpoint', title: '项目设置页改版', text: '已完成导航分组和项目选择器，下一步验证窄窗口下的布局。', anchors: [] }
  ]
  await writeFile(path, JSON.stringify(book))
}

export default async function run({ cdp, waitFor, check, box }) {
  const ev = cdp.evaluate
  const sel = id => `[data-testid="${id}"]`
  const q = s => `document.querySelector(${JSON.stringify(s)})`
  const count = `document.querySelectorAll('${sel('memory-item')}').length`
  const row = kind => `${sel('memory-item')}[data-kind="${kind}"]`
  const viewport = (width, height) => cdp.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const tap = async (id, prefix = '') => {
    const target = prefix + ' ' + sel(id)
    await waitFor(`!!${q(target)} && !${q(target)}.disabled`)
    await ev(`${q(target)}.scrollIntoView({ block: 'nearest', behavior: 'instant' })`)
    await click(cdp, target, { waitMs: 220 })
  }
  const fill = async (s, value) => {
    await waitFor(`!!${q(s)}`)
    await ev(`${q(s)}.focus(); ${q(s)}.select()`)
    await typeText(cdp, value)
  }
  const toggle = sel('project-memory-toggle')
  const resident = sel('memory-resident')
  const second = join(box.runDir, 'other-project')
  await mkdir(second, { recursive: true })
  await viewport(1220, 900)
  await waitFor('s.conn === "ready" && !!s.settings')
  await ev(`window.__yanStore.getState().patchSettings(${JSON.stringify({ lang: 'zh-CN', theme: 'light', recentCwds: [box.project, second] })})`)
  const getProject = cwd => ev(`window.__yanStore.getState().settings.projects.find(p => p.cwd === ${JSON.stringify(cwd)})`)
  const project = await getProject(box.project)
  const other = await getProject(second)
  const inspect = () => ev('window.yan.projectMemory()')
  const projectRow = `[data-sidebar-row="folder:${project.id}"]`
  await waitFor(`!!${q(projectRow)}`)
  await click(cdp, projectRow, { button: 'right' })
  const menu = '[data-testid="v3-project-menu"] [data-key="settings"]'
  await waitFor(`!!${q(menu)}`)
  await click(cdp, menu)
  await waitFor(`!!${q(sel('project-open-memory'))}`)
  check('项目详情只保留管理入口', await ev(`!!${q(sel('v3-settings-nav-memory'))} && !${q(toggle)}`))
  await tap('project-open-memory')
  await waitFor(`!!${q(toggle)} && !!${q(sel('memory-empty'))}`)
  check('跳转至独立记忆页，默认关闭', !(await inspect()).enabled && await ev(`!!${q(sel('v3-memory-settings'))}`))
  await tap('project-memory-toggle')
  await waitFor(`!!${q(resident)}`)
  const view = await inspect()
  check('开启后无摘要模型选项，常驻内容为空', view.enabled && !('model' in view) && view.profile === '' && !view.items.length && !await ev(`!!${q('[data-testid="project-memory-model"]')}`))
  await seed(box, project, other)
  await ev('window.__yanStore.getState().refreshSessions()')
  await tap('memory-refresh')
  await waitFor(`${count} === 4`)
  check('新会话常驻预览只含全局偏好，项目笔记在其项目内常驻', await ev(`${q(sel('memory-profile'))}.textContent.includes('一律使用中文') && !${q(sel('memory-profile'))}.textContent.includes('按钮') && !!${q(row('note') + ' ' + sel('memory-resident-tag'))} && !${q(row('checkpoint') + ' ' + sel('memory-resident-tag'))}`))
  check('无项目选择器，同一页显示两个来源项目', await ev(`!${q(sel('memory-project-picker'))} && ${q(row('episode'))}.textContent.includes('other-project') && !!${q(row('note') + ' ' + sel('memory-source'))}`))
  await cdp.shot('memory-overview')
  await fill(`${sel('memory-search')} input`, 'BUTTON-COPY')
  await waitFor(`${count} === 1 && !!${q(row('note'))}`)
  check('可按关键词搜索记忆', true)
  await tap('memory-expand', row('note'))
  await tap('memory-edit', row('note'))
  await fill(`${sel('memory-title')} input`, '用语规范')
  await fill(sel('memory-body'), '操作按钮使用简短动词，正文保留完整说明。')
  await click(cdp, `${sel('memory-editor')} [aria-label="移除关键词 文案"]`)
  await fill(sel('memory-keywords'), '界面用语')
  check('编辑时默认勾选锁定', await ev(`${q(sel('memory-lock-on-save'))}.querySelector('[data-slot="checkbox"]').hasAttribute('data-checked')`))
  await cdp.shot('memory-editor')
  await tap('memory-save')
  await waitFor(`!!${q(sel('memory-lock'))}`)
  const saved = (await inspect()).items.find(i => i.id === 'n')
  check('笔记标题、正文与关键词已落盘并锁定', saved.title === '用语规范' && saved.text.includes('完整说明') && saved.anchors[1] === '界面用语' && saved.pinned)
  await tap('memory-lock')
  check('可解锁', !(await inspect()).items.find(i => i.id === 'n').pinned)
  await tap('memory-edit', row('note'))
  await fill(sel('memory-body'), '未保存的草稿')
  await ev(`window.yan.projectMemory(${JSON.stringify({action:'edit', id:'n', version:saved.version+1, text:'另一处已修订', pinned:false})})`)
  await tap('memory-save')
  await waitFor(`!!${q(sel('memory-editor') + ' [role="alert"]')}`)
  check('版本冲突保留草稿，未覆盖其他修改', await ev(`${q(sel('memory-body'))}.value === '未保存的草稿'`) && (await inspect()).items.find(i=>i.id==='n').text==='另一处已修订')
  await tap('memory-cancel')
  await tap('v3-settings-nav-session')
  await tap('v3-settings-nav-memory')
  await waitFor(`${count} === 4`)
  check('侧栏重进仍显示更改', await ev(`${q(row('note'))}.textContent.includes('用语规范')`))
  await tap('memory-filter')
  await tap('memory-filter-episode')
  await waitFor(`${count} === 1 && !!${q(row('episode'))}`)
  await tap('memory-expand', row('episode'))
  await waitFor(`!!${q(sel('memory-details') + ' blockquote')}`)
  check('查看空闲摘要的来源、模型和用户原话', await ev(`['单测范围讨论','fake/fake-model','不要运行全量测试'].every(s => ${q(sel('memory-details'))}.textContent.includes(s))`))
  await viewport(640, 660)
  await ev(`window.__yanStore.getState().patchSettings({theme: 'dark'})`)
  await waitFor(`${q(sel('settings-root'))}.dataset.layout === 'stacked'`)
  await ev(`${q(sel('memory-details'))}.scrollIntoView({block:'center'})`)
  await cdp.shot('memory-narrow')
  check('窄窗列表无横向溢出', await ev(`((e) => e.scrollWidth <= e.clientWidth + 1)(${q(sel('memory-library'))})`))
  await tap('memory-edit', row('episode'))
  await fill(sel('memory-body'), '只运行变更相关的单元测试。')
  await tap('memory-save')
  await waitFor(`!!${q(sel('memory-details'))}`)
  check('修订后保留全局摘要的来源类型', (await inspect()).items.some(i => i.kind === 'episode' && i.text === '只运行变更相关的单元测试。'))
  await viewport(1220, 900)
  await tap('memory-origin')
  await waitFor(`!!document.querySelector('.msg-located')`, 6000)
  check('跨项目打开来源会话并高亮原文', await ev(`document.querySelector('.msg-located').textContent.includes('不要运行全量测试')`))
  const bounds = await ev(`(() => {
    const row = document.querySelector('.v3-msg.user.msg-located')
    const bubble = row.querySelector('.v3-bubble')
    const toolbar = row.querySelector('.v3-user-actions')
    const reply = document.querySelector('.v3-msg.assistant')
    const style = getComputedStyle(bubble)
    return {
      flash: style.animationName,
      inset: style.boxShadow.includes('inset'),
      bounded: getComputedStyle(row).animationName === 'none' && getComputedStyle(toolbar).animationName === 'none',
      gap: reply.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom
    }
  })()`)
  check('定位仅高亮气泡，内描边不侵入工具栏或下一条回复',
    bounds.flash === 'v3-user-nav-flash' && bounds.inset && bounds.bounded && bounds.gap > 0, bounds)
  await cdp.shot('memory-jump')
  await ev(`window.__yanStore.getState().openSettings('memory')`)
  await waitFor(`${count} === 4`)
  await tap('memory-expand', row('note'))
  await tap('memory-scope', row('note'))
  await waitFor(`${q(sel('memory-profile'))}.textContent.includes('用语规范')`)
  check('笔记设为全局后进入项目外常驻预览', (await inspect()).items.find(i => i.id === 'n').scope === 'global')
  await ev(`${q(resident)}.open = true; ${q(resident)}.scrollIntoView({ block: 'start' })`)
  await cdp.shot('memory-resident')
  await tap('project-memory-toggle')
  await waitFor(`!${q(resident)}`)
  check('关闭后隐藏常驻预览，仍可审阅已保存的记忆', !(await inspect()).enabled && await ev(`${count} === 4`))
  await tap('memory-expand', row('checkpoint'))
  await tap('memory-forget')
  check('遗忘需要二次确认', (await inspect()).items.length === 4)
  await tap('memory-confirm')
  await waitFor(`${count} === 3`)
  check('遗忘只删除这一条，同源摘要与其他记忆保留', (await inspect()).items.map(i => i.id).sort().join() === 'e,n,p')
}
