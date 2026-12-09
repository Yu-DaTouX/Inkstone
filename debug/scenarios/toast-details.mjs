export const meta = { description: '通知弹窗：右上角、固定三行高、新的在上；标题截断，问题通知带详情按钮；无定位时展开完整原文，会话错误时定位到错误卡' }

export default async function run({ cdp, box, newSession, turn, check, waitFor, sleep, shot }) {
  const ev = (expr) => cdp.evaluate(expr)
  await newSession(box.project)
  await ev(`window.__yanStore.getState().patchSettings({ lang: 'zh-CN', theme: 'dark' })`)

  await ev(`window.__yanStore.getState().notify('error', '这是一条非常长的通知标题用来测试单行截断效果，它应该只显示一行并在末尾加上省略号\\n完整错误详情：模型返回 500，请检查配置。')`)
  await waitFor(`!!document.querySelector('.ui-toast')`)
  const toast = await ev(`(() => {
    const node = document.querySelector('.ui-toast')
    const title = node?.querySelector('.ui-toast__title')
    const detail = node?.querySelector('[data-testid="toast-detail"]')
    const style = title ? getComputedStyle(title) : null
    const rect = node.getBoundingClientRect()
    return {
      title: title?.textContent ?? '',
      overflows: title ? title.scrollHeight > title.clientHeight + 1 || title.scrollWidth > title.clientWidth + 1 : false,
      detail: detail?.textContent ?? '',
      lines: style ? Math.round(title.getBoundingClientRect().height / parseFloat(style.lineHeight || '0')) : 0,
      top: Math.round(rect.top),
      rightGap: Math.round(document.documentElement.clientWidth - rect.right),
      height: Math.round(rect.height)
    }
  })()`)
  check('长通知标题截断且不超过两行', !!toast.title && toast.overflows && toast.lines >= 1 && toast.lines <= 2, toast)
  check('通知在窗口右上角', toast.top < 160 && toast.rightGap < 120, toast)
  check('问题通知带详情按钮', toast.detail === '详情', toast)
  await shot('toast-detail-button')
  await ev(`document.querySelector('.ui-toast [data-testid="toast-detail"]')?.click()`)
  await waitFor(`!!document.querySelector('[data-testid="toast-details"]')`)
  const dialog = await ev(`(() => {
    const node = document.querySelector('[data-testid="toast-details"]')
    return { title: node?.querySelector('.ui-dialog__title')?.textContent ?? '', text: node?.querySelector('.ui-toast-detail__text')?.textContent ?? '' }
  })()`)
  check('无定位时详情展开完整原文', dialog.text.includes('完整错误详情') && dialog.text.includes('模型返回 500'), dialog)
  await shot('toast-detail-dialog')
  await ev(`document.querySelector('[data-testid="toast-details"] .ui-dialog__close')?.click()`)
  await waitFor(`!document.querySelector('[data-testid="toast-details"]')`)

  await ev(`window.__yanStore.getState().notify('info', '堆叠第一条')`)
  await sleep(300)
  await ev(`window.__yanStore.getState().notify('success', '堆叠第二条')`)
  await sleep(600)
  const stack = await ev(`(() => [...document.querySelectorAll('.ui-toast:not([data-leaving])')].map((node) => ({ text: node.querySelector('.ui-toast__title')?.textContent ?? '', top: Math.round(node.getBoundingClientRect().top), height: Math.round(node.getBoundingClientRect().height) })))()`)
  const first = stack.findIndex((item) => item.text === '堆叠第一条')
  const second = stack.findIndex((item) => item.text === '堆叠第二条')
  check('多条通知新的在上、旧的下移', second >= 0 && first > second && stack[first].top > stack[second].top, stack)
  check('相邻通知之间留有间距', second >= 0 && first > second && stack[first].top - stack[second].top > stack[second].height, stack)
  check('每条通知高度一致（固定三行）', stack.length > 1 && stack.every((item) => item.height === stack[0].height) && stack[0].height === toast.height, { stack, height: toast.height })
  await shot('toast-stack')
  await ev(`document.querySelectorAll('.ui-toast__close').forEach((button) => button.click())`)
  await waitFor(`!document.querySelector('.ui-toast')`, 5000)

  await turn('FAILUSAGE 通知详情测试')
  await waitFor(`!!document.querySelector('[data-testid="v3-error-card"]')`, 20000)
  await waitFor(`!!document.querySelector('.ui-toast [data-testid="toast-detail"]')`, 20000)
  await ev(`document.querySelector('.ui-toast [data-testid="toast-detail"]')?.click()`)
  await waitFor(`!!document.querySelector('[data-testid="v3-error-card"][data-flash]')`)
  check('会话错误的详情跳到错误卡', true)
  await shot('toast-detail-jump')
}
