export const meta = { description: '通知弹窗：标题单行截断，问题通知带详情按钮；无定位时展开完整原文，会话错误时定位到错误卡' }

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
    return {
      title: title?.textContent ?? '',
      whiteSpace: style?.whiteSpace,
      overflows: title ? title.scrollWidth > title.clientWidth : false,
      detail: detail?.textContent ?? '',
      lines: style ? Math.round(title.getBoundingClientRect().height / parseFloat(style.lineHeight || '0')) : 0
    }
  })()`)
  check('长通知标题只显示一行并截断', !!toast.title && toast.whiteSpace === 'nowrap' && toast.overflows && toast.title.endsWith('…'), toast)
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

  await turn('FAILUSAGE 通知详情测试')
  await waitFor(`!!document.querySelector('[data-testid="v3-error-card"]')`, 20000)
  await waitFor(`!!document.querySelector('.ui-toast [data-testid="toast-detail"]')`, 20000)
  await ev(`document.querySelector('.ui-toast [data-testid="toast-detail"]')?.click()`)
  await waitFor(`!!document.querySelector('[data-testid="v3-error-card"][data-flash]')`)
  check('会话错误的详情跳到错误卡', true)
  await shot('toast-detail-jump')
}
