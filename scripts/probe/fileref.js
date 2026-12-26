;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait: sleep, query: q } = probe
  const ok = probe.checkIndented(out)
  const store = window.__yanStore

  try {
    for (let i = 0; i < 60; i++) {
      if (q('[data-testid="composer-input"]') && store?.getState().settings) break
      await sleep(250)
    }
    await sleep(600)

    out.push('=== 主进程校验通道 ===')
    const bad = await window.yan.describeFiles(['C:\\definitely\\not\\here\\nope.ts'])
    ok(Array.isArray(bad) && bad.length === 1, 'describeFiles 返回数组')
    ok(bad[0]?.ok === false, '不存在的路径被主进程拒绝（而不是当成可以引用）')
    out.push(`  拒绝原因 = ${JSON.stringify(bad[0]?.error ?? '')}`)

    const rel = await window.yan.describeFiles(['package.json'])
    ok(rel[0]?.ok === false, '相对路径被拒绝（授权只认真实绝对路径）')

    out.push('')
    out.push('=== 标签渲染 ===')
    store.getState().clearAttachments()
    store.getState().addAttachments([
      {
        id: 'probe-ref',
        name: 'probe.ts',
        mimeType: 'text/typescript',
        size: 2048,
        data: '',
        preview: '',
        kind: 'file',
        path: 'C:\\tmp\\probe.ts'
      }
    ])
    await sleep(300)

    const tag = [...document.querySelectorAll('[data-testid="composer-v3"] .t3-attachment-file')].find((el) => (el.textContent ?? '').includes('probe.ts'))
    ok(!!tag, '文件引用渲染成独立的文件行')
    if (tag) {
      ok(tag.querySelector('.t3-attachment-file__name')?.textContent === 'probe.ts', '文件行显示名称')
      const size = tag.querySelector('.t3-attachment-file__size')?.textContent ?? ''
      ok(/^2(\.0)? ?KB$/.test(size), '文件行显示大小', JSON.stringify(size))
      ok(!!tag.querySelector('.ui-file-icon svg') && !tag.querySelector('img'), '用文件类型图标而不是图片缩略图')
      ok(!tag.querySelector('.t3-attachment__ref') && !tag.querySelector('.t3-attachment__open'), '文件行没有 @图N 徽标与图片查看入口')
      ok(/probe\.ts/.test(tag.querySelector('button[aria-label]')?.getAttribute('aria-label') ?? ''), '移除按钮的可访问名带文件名', tag.querySelector('button[aria-label]')?.getAttribute('aria-label') ?? '')
      const box = tag.getBoundingClientRect()
      const nameBox = tag.querySelector('.t3-attachment-file__name')?.getBoundingClientRect()
      ok(box.width > 40 && nameBox?.width > 1 && nameBox?.height > 1, '文件名可见', `${Math.round(box.width)}×${Math.round(box.height)}`)
    }

    const send = q('[data-testid="composer-v3"] .t3-send')
    ok(!!send, '找到发送按钮')
    if (send) {
      const st = store.getState()
      out.push(`  发送按钮 disabled = ${send.disabled}（conn = ${st.conn}）`)
      ok(st.attachments.length === 1, '附件确实进了 store（发送判据用的就是它）')
      ok(send.disabled === false, '只有附件（没有文字）时发送按钮可用')
    }

    store.getState().clearAttachments()
    await sleep(200)
    ok(!q('[data-testid="composer-v3"] .t3-attachment-file'), '清理后文件行消失')

    out.push('')
    out.push('=== @ 引用会话 ===')
    const until = async (test, ms = 4000) => {
      for (let i = 0; i < ms / 100; i++) { const hit = test(); if (hit) return hit; await sleep(100) }
      return null
    }
    const input = q('[data-testid="composer-input"]')
    const rows = () => [...document.querySelectorAll('#composer-command-menu [role="option"], [role="listbox"] [role="option"]')].map((el) => el.textContent ?? '')
    const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }))
    input.focus()
    document.execCommand('insertText', false, '参考 @sess')
    ok(!!(await until(() => rows().some((row) => row.includes('@session:')))), '输入 @sess 出现会话类型提示', rows().join(' | ').slice(0, 160))
    const hintAt = rows().findIndex((row) => row.includes('@session:'))
    ok(hintAt === rows().length - 1, '类型提示排在文件后面', `${hintAt + 1}/${rows().length}`)
    const tail = 'ion:'
    document.execCommand('insertText', false, tail)
    ok(!!(await until(() => rows().length && !rows().some((row) => row.includes('@session:')))), '写成 @session: 后列出历史会话', rows().join(' | ').slice(0, 160))
    await sleep(200)
    enter()
    const quoted = await until(() => store.getState().attachments.find((item) => item.kind === 'file' && item.path))
    ok(!!quoted, '选中会话后加成附件，模型能读到内容', quoted?.path ?? '')
    ok(input.textContent.trim() === '参考', '正文里不留没人认识的 @session: 文字', JSON.stringify(input.textContent))
    store.getState().clearAttachments()
  } catch (error) {
    out.push('  探针出错: ' + (error?.message ?? String(error)))
  }

  return out.join('\n')
})()
