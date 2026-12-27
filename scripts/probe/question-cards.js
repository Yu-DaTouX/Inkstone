;(async () => {
  const { byTestId: q, checkLines, until } = window.__yanProbe
  const out = []
  const check = checkLines(out, true)
  const store = window.__yanStore
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  if (!check(await until(() => store.getState().session && q('composer-v3'), 5000), '会话与输入框就绪')) return out.join('\n')
  const { messages, uiRequests, uiCollapsed, uiDrafts } = store.getState()
  const time = Date.now()
  const history = () => q('v3-question-receipt') || q('v3-question-history')
  const request = {
    id: 'fixture-layout', method: 'input', title: '哪些内容需要放进周报？', timeout: 300000,
    form: [{ name: 'sections', kind: 'multi', label: '可选择多项，也可以在下方补充', options: [
      { label: '本周进展', description: '整理已经完成的工作和关键结果' },
      { label: '待解决的问题', description: '列出目前的阻碍，以及需要协调的资源' },
      { label: '下周计划', description: '按优先级排列接下来的任务' }
    ] }]
  }
  try {
    store.setState({ uiCollapsed: false, messages: [
      { id: 'qa-user', role: 'user', text: '帮我整理一份项目周报。', timestamp: time - 5000 },
      { id: 'qa-response', role: 'assistant', timestamp: time - 4000, text: '', toolCalls: [{
        id: 'qa-answered', name: 'question', status: 'done', startedAt: time - 4000, endedAt: time - 2000,
        args: { question: '周报主要给谁看？', options: ['项目组成员', '管理层', '外部客户'] }, details: { answer: '项目组成员' }
      }] }
    ], uiRequests: [request] })
    const options = () => document.querySelectorAll('.v3-qoption')
    if (!check(await until(() => options().length === 3 && q('composer-answer-submit'), 4000), '多选题与主输入框联动')) return out.join('\n')
    options()[0].click()
    options()[2].click()
    const chosen = () => document.querySelectorAll('.v3-qoption[aria-pressed=true]').length
    check(await until(() => chosen() === 2 && !q('composer-answer-submit').disabled, 2000), '多选后提交可用')
    check([...options()].every(el => el.scrollWidth <= el.clientWidth + 1), '说明和快捷键不溢出')
    q('v3-question-toggle').click()
    check(await until(() => q('v3-question-body').hidden, 1500), '收起问题')
    q('v3-question-toggle').click()
    check(await until(() => !q('v3-question-body').hidden && chosen() === 2, 1500), '重新展开保留已选项')
    if (check(await until(history, 2500), '问答记录已渲染')) {
      history().querySelector('button').click()
      check(await until(() => history().querySelector('[data-chosen]')?.textContent.includes('项目组成员'), 2000), '展开记录标明原回答')
    }
    await wait(1200)
    const editorId = 'fixture-clear-prefill'
    store.setState({ uiRequests: [{ id: editorId, method: 'editor', title: '编辑摘要', prefill: '原摘要' }] })
    check(await until(() => q('v3-question-editor')?.querySelector('textarea')?.value === '原摘要', 2000), '尚未编辑时显示预填内容')
    store.getState().setUiDraft(editorId, '')
    check(await until(() => q('v3-question-editor')?.querySelector('textarea')?.value === '', 1500), '主动清空后不再回填原摘要')
    store.setState({ uiRequests: [{ id: 'fixture-format', method: 'select', title: '希望用哪种格式交付？', options: ['Markdown 文档', 'Word 文档', '直接在对话中展示'] }] })
    check(await until(() => q('v3-question-option-2') && !options().length, 2000), '直接作答题与多选题切换')
    await wait(600)
    const title = '希望用哪种格式交付？'
    store.setState({ uiRequests: [{
      id: 'fixture-single', method: 'input', title, message: title,
      form: [{ name: 'format', kind: 'choice', label: title, options: [
        { label: 'Markdown 文档', description: '适合放进项目仓库，方便后续修改' },
        { label: 'Word 文档', description: '保留排版，方便分享和批注' },
        { label: '直接在对话中展示', description: '不生成文件，直接查看内容' }
      ] }]
    }] })
    if (check(await until(() => options().length === 3 && options()[0].dataset.kind === 'choice', 2500), '显示单选表单')) {
      check(!q('v3-question-body').querySelector('.v3-qmsg, .v3-qfield-label'), '单选标题与题干相同时只显示一次')
      const ready = () => !q('composer-answer-submit').disabled
      options()[0].click()
      check(await until(() => chosen() === 1 && ready(), 1500), '单选后可以提交')
      options()[1].click()
      check(await until(() => chosen() === 1 && options()[1].getAttribute('aria-pressed') === 'true', 1500), '改选时只保留新选项')
      await wait(1300)
      options()[1].click()
      check(await until(() => !chosen() && !ready(), 1500), '再点取消，空回答不可提交')
    }
    const badge = () => document.querySelectorAll('.v3-qrec').length
    store.setState({ uiRequests: [{
      id: 'fixture-recommend', method: 'select', title: '周报多久发一次？', options: ['每周五', '每两周'],
      optionDetails: [{ label: '每周五', description: '进展及时，内容较短', recommended: true }, { label: '每两周', description: '内容更完整，反馈会慢一些' }]
    }] })
    check(await until(() => q('v3-question-option-0')?.querySelector('.v3-qrec') && badge() === 1 && q('v3-question-option-1').querySelector('.v3-qoption-desc'), 2000), '直接作答的选项带说明，只有一项标推荐')
    await wait(900)
    const layout = '周报用哪种版式？'
    store.setState({ uiRequests: [{
      id: 'fixture-preview', method: 'input', title: layout, message: layout,
      form: [{ name: 'answer', kind: 'choice', label: layout, options: [
        { label: '左右分栏', description: '进展和问题并排', recommended: true, preview: '+----------+----------+\n| 本周进展 | 待解决   |\n| - 接口   | - 部署   |\n| - 登录页 | - 权限   |\n+----------+----------+' },
        { label: '从上到下', description: '手机上更好读', preview: '+---------------------+\n| 本周进展            |\n| - 接口              |\n+---------------------+\n| 待解决              |\n| - 部署              |\n+---------------------+' }
      ] }]
    }] })
    const shown = () => document.querySelector('.v3-qpreview[data-on]')
    if (check(await until(() => options().length === 2 && shown()?.textContent.includes('待解决   |'), 2500), '没选时先展示第一项的示意图')) {
      const pane = q('v3-question-preview')
      const height = pane.offsetHeight
      options()[1].click()
      check(await until(() => shown()?.textContent.startsWith('+---------------------+'), 1500), '选中后示意图跟着换')
      check(pane.offsetHeight === height && document.querySelectorAll('.v3-qpreview[data-on]').length === 1, '切换示意图时高度不变')
      await wait(900)
    }
    store.setState({ uiRequests: [] })
    await until(() => !options().length && !q('composer-answer-submit'), 1500)
    const box = () => q('composer-input').textContent.trim()
    const write = text => { q('composer-input').focus(); document.execCommand('insertText', false, text) }
    write('先记一句：明天改登录页')
    if (check(await until(() => box() === '先记一句：明天改登录页', 1500), '提问前先写了聊天草稿')) {
      const original = store.getState().answerUi
      let picked = null
      store.setState({ answerUi: async res => {
        picked = res
        store.setState({ uiRequests: [] })
        return true
      } })
      const ask = id => store.setState({ uiRequests: [{ id, method: 'input', title: '用哪个库？', form: [{ name: 'lib', kind: 'choice', label: '用哪个库？', options: [{ label: '甲' }, { label: '乙' }] }] }] })
      ask('fixture-draft')
      await until(() => options().length === 2 && q('composer-answer-submit'), 2500)
      await wait(700)
      options()[1].click()
      check(await until(() => chosen() === 1 && box() === '' && !q('composer-answer-submit').disabled, 1500), '选中选项后草稿先收起来')
      q('composer-answer-submit').click()
      check(await until(() => picked, 1500) && JSON.parse(picked.value).lib === '乙', `提交的是选中的选项：${picked?.value}`)
      check(await until(() => box() === '先记一句：明天改登录页', 2500), `回答完草稿回到输入框：${box()}`)
      document.getSelection().selectAllChildren(q('composer-input'))
      document.execCommand('delete')
      await until(() => box() === '', 1000)
      for (const pause of [300, 60]) {
        picked = null
        ask(`fixture-typed-${pause}`)
        await until(() => options().length === 2 && q('composer-answer-submit'), 2500)
        await wait(700)
        write('都不用')
        await until(() => box() === '都不用', 1000)
        await wait(pause)
        options()[0].click()
        check(await until(() => chosen() === 1 && box() === '', 1500), `写了字再点选项（隔 ${pause}ms），输入框清空：${box()}`)
        q('composer-answer-submit').click()
        check(await until(() => picked, 1500) && JSON.parse(picked.value).lib === '甲', `先写字再改选，以选项为准：${picked?.value}`)
        await wait(300)
      }
      store.setState({ answerUi: original })
      await wait(500)
    }
    store.setState({ uiRequests: [{
      id: 'fixture-pages', method: 'input', title: '发布前确认三件事', form: [
        { name: 'when', kind: 'choice', label: '什么时候发？', options: [{ label: '今天', description: '赶上本周的更新', recommended: true }, { label: '下周一', description: '多留两天试用' }] },
        { name: 'who', kind: 'multi', label: '通知哪些人？', options: [{ label: '项目组' }, { label: '客户' }] },
        { name: 'note', kind: 'text', label: '还要补充什么？', optional: true }
      ]
    }] })
    const label = () => document.querySelector('.v3-qfield-label')?.textContent ?? ''
    const step = () => [...document.querySelectorAll('.v3-qstep')].findIndex(el => el.getAttribute('aria-current') === 'step')
    const send = () => q('composer-answer-submit')
    const typed = () => q('composer-input').textContent.trim()
    const type = text => { q('composer-input').focus(); document.execCommand('insertText', false, text) }
    if (check(await until(() => label() === '什么时候发？' && step() === 0 && document.querySelectorAll('.v3-qfield').length === 1 && send(), 2500), '几项的表单一页只问一件事')) {
      check(!q('v3-question-body').querySelector('input, textarea, .v3-qfoot'), '自行回复只在主输入框，卡片里没有输入框和按钮')
      check(send().textContent.includes('下一步') && send().disabled && q('v3-question-form-back').disabled, '没答时下一步不可点')
      const head = document.querySelector('.v3-qhead').getBoundingClientRect(), bars = q('v3-question-steps').getBoundingClientRect()
      const status = q('v3-question-badge').getBoundingClientRect()
      check(Math.abs(bars.left + bars.width / 2 - head.left - head.width / 2) < 6 && Math.abs(bars.top + bars.height / 2 - status.top - status.height / 2) < 4, '进度条在第一行正中')
      document.activeElement?.blur?.()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }))
      check(await until(() => chosen() === 1 && !send().disabled, 1500), '数字键选中当前页的选项')
      await wait(700)
      send().click()
      check(await until(() => label() === '通知哪些人？' && step() === 1 && document.activeElement === options()[0], 1500), '翻到第二页，焦点落在第一个选项')
      type('财务')
      check(await until(() => typed() === '财务' && !send().disabled, 1500), '第二页在主输入框自己写')
      q('v3-question-form-back').click()
      check(await until(() => step() === 0 && chosen() === 1 && typed() === '', 1500), '翻回去选项还在，输入框不串页')
      q('v3-question-form-forward').click()
      check(await until(() => step() === 1 && typed() === '财务', 1500), '再翻过来，写的字回到输入框')
      await wait(700)
      q('composer-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }))
      check(await until(() => step() === 2 && typed() === '' && send().textContent.includes('提交回答') && !send().disabled, 1500), '写完按回车翻页，最后一页变成提交，选填可以直接交')
      const deliver = store.getState().answerUi
      let answer = null
      store.setState({ answerUi: async res => { answer = res; return true } })
      await wait(100)
      send().click()
      check(await until(() => answer, 1500) && JSON.stringify(JSON.parse(answer.value)) === JSON.stringify({ when: '今天', who: ['财务'], note: '' }), `提交带上每一页的答案：${answer?.value}`)
      store.setState({ uiRequests: [{ id: 'fixture-secret', method: 'input', sensitive: true, title: '连接测试库', form: [
        { name: 'env', kind: 'choice', label: '连哪个库？', options: [{ label: '测试库' }, { label: '预发布库' }] },
        { name: 'pw', kind: 'secret', label: '数据库密码' }
      ] }] })
      check(await until(() => label() === '连哪个库？' && send() && !q('v3-question-body').querySelector('input, textarea, .v3-qfoot'), 2000), '含密钥的表单，普通页同样用主输入框')
      options()[0].click()
      await until(() => !send().disabled, 1000)
      send().click()
      check(await until(() => q('v3-question-secret') && !send() && document.activeElement === q('v3-question-secret'), 1500), '密钥页只在卡片的密码框里填，主输入框还给聊天')
      await wait(500)
      type('留给聊天的草稿')
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      check(await until(() => typed() === '留给聊天的草稿', 1500), '在密文页写聊天草稿')
      q('v3-question-form-back').click()
      check(await until(() => step() === 0 && typed() === '', 1500), '返回普通页不把聊天草稿当成回答')
      q('v3-question-form-forward').click()
      check(await until(() => q('v3-question-secret') && typed() === '留给聊天的草稿', 1500), '回到密文页恢复聊天草稿')
      answer = null
      const input = q('v3-question-secret')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'fixture-pw')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(100)
      q('v3-question-form-submit').click()
      check(await until(() => answer, 1500) && JSON.stringify(JSON.parse(answer.value)) === JSON.stringify({ env: '测试库', pw: 'fixture-pw' }) && typed() === '留给聊天的草稿', '密钥随答案提交，没有进主输入框，聊天草稿仍保留')
      store.setState({ answerUi: deliver })
    }
  } finally {
    store.setState({ messages, uiRequests, uiCollapsed, uiDrafts })
  }
  return out.join('\n')
})()
