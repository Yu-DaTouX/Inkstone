export const meta = { description: '从上下文右栏精准定位长会话中的同名工具调用，自动展开折叠并核对结果' }

export default async function run({ cdp, newSession, waitFor, check, shot, sleep }) {
  const ev = code => cdp.evaluate(code)
  await newSession()
  await ev(`window.__yanStore.getState().patchSettings({ theme: 'dark', lang: 'zh-CN', reduceMotion: false })`)
  const call = (id, marker, size) => ({ id, name: 'read', args: { path: 'shared.txt' }, output: `${marker} ${'fixture '.repeat(size)}`, status: 'ok' })
  const extra = [
    { id: 'search-first', name: 'web_search', args: { query: 'fixture' }, output: `FIRST-SEARCH-RESULT ${'fixture '.repeat(50)}`, status: 'ok' },
    { id: 'search-second', name: 'web_search', args: { query: 'fixture' }, output: `SECOND-SEARCH-RESULT ${'fixture '.repeat(25)}`, status: 'ok' },
    { id: 'todo-result', name: 'todos', args: { action: 'complete', index: 1 }, output: 'TODO-EXACT-RESULT', status: 'ok' }
  ]
  const messages = [
    { id: 'jump-user', role: 'user', text: 'Inspect the fixture.' },
    { id: 'jump-first', role: 'assistant', text: '', toolCalls: [call('read-first', 'FIRST-EXACT-RESULT', 200)] },
    { id: 'jump-second', role: 'assistant', text: '', toolCalls: [call('read-second', 'SECOND-EXACT-RESULT', 100), ...extra] },
    { id: 'jump-reply', role: 'assistant', text: 'Finished inspecting the fixture.' },
    ...Array.from({ length: 64 }, (_, index) => [
      { id: `user-${index}`, role: 'user', text: `Question ${index}` },
      { id: `reply-${index}`, role: 'assistant', text: `Reply ${index}` }
    ]).flat()
  ]
  await ev(`(() => {
    window.__yanStore.setState(s => ({ messages: ${JSON.stringify(messages)}, session: { ...s.session, isAgentRunning: false, isStreaming: false }, stats: { ...s.stats, contextUsage: { tokens: 8000, contextWindow: 400000 } } }));
    const panel = window.__yanRightPanel.getState();
    panel.open({ id: 'context', kind: 'context' });
    panel.setOpen(true);
  })()`)
  const rows = `[data-testid="v3-wb-ctx-tool"]`
  await waitFor(`document.querySelectorAll('${rows}').length === 5 && !!document.querySelector('[data-turn-id="reply-63"]')`)
  check('首轮尚未挂载，需经虚拟列表定位', await ev(`!document.querySelector('[data-turn-id="jump-first"]')`))
  const expected = [['read-first', 'FIRST-EXACT-RESULT'], ['read-second', 'SECOND-EXACT-RESULT'], ['search-first', 'FIRST-SEARCH-RESULT'], ['search-second', 'SECOND-SEARCH-RESULT'], ['todo-result', 'TODO-EXACT-RESULT']]
  for (const [index, [id, marker]] of expected.entries()) {
    const target = `[data-tool-call-id="${id}"].msg-located`
    await ev(`document.querySelectorAll('${rows}')[${index}].click()`)
    await waitFor(`!!document.querySelector('${target}')`)
    await sleep(250)
    const result = await ev(`(() => {
      const button = document.querySelector('${target}');
      const header = button.getBoundingClientRect();
      const stream = button.closest('.v3-stream').getBoundingClientRect();
      const group = button.closest('.v3-step-group');
      return {
        visible: header.top >= stream.top && header.bottom <= stream.bottom,
        rects: [header.top, header.bottom, stream.top, stream.bottom, button.closest('.v3-stream').scrollTop],
        open: button.getAttribute('aria-expanded') === 'true',
        correct: !!button.closest('.v3-step').querySelector('.v3-step-detail')?.textContent.includes('${marker}'),
        grouped: !!group?.querySelector('[data-testid="v3-step-group-list"]'),
        onlyHighlight: document.querySelectorAll('[data-tool-call-id].msg-located').length === 1
      };
    })()`)
    check(`${id} 可见、单独高亮且展开的是自己的输出`, result.visible && result.open && result.correct && result.onlyHighlight && (index >= 2 || result.grouped), result)
    if (index === 1) await shot('context-tool-jump')
  }
}
