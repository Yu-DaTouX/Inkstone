export const meta = { description: '单个可自填字段的表单提问：卡片里没有自填框和按钮行，跳过在卡头，主输入框的文字和勾选项一起提交；分别验证输入框回车、输入框的「提交回答」、只勾选项不写字回车' }

async function pressEnter(cdp) {
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
}

export default async function run({ cdp, box, waitFor, check, sleep, shot, newSession }) {
  const ev = (expr) => cdp.evaluate(expr)
  await ev(`window.__yanStore.getState().patchSettings({ theme: 'dark', lang: 'zh-CN' })`)
  const answerOf = `(() => { const call = [...window.__yanStore.getState().messages].reverse().flatMap((m) => m.toolCalls ?? []).find((c) => c.name === 'question' && c.status !== 'running'); return call ? String(call.output ?? '') : '' })()`

  for (const via of ['enter', 'button', 'picks']) {
    await newSession(box.project)
    await ev(`void window.__yanStore.getState().send('MULTIASK ${via}')`)
    await waitFor(`!!document.querySelector('[data-testid="v3-question-form"]')`, 30000, 50)
    await sleep(300)
    check(`${via}：卡片里没有自填框`, await ev(`!document.querySelector('.v3-qother')`))
    check(`${via}：跳过只在卡头出现一次`, await ev(`document.querySelectorAll('[data-testid="v3-question-skip"]').length === 1 && !!document.querySelector('.v3-qhead [data-testid="v3-question-skip"]')`))
    check(`${via}：卡片和输入框之间没有按钮行`, await ev(`!document.querySelector('[data-testid="v3-question-form-submit"]') && !document.querySelector('[data-testid="v3-question-form-skip"]')`))
    check(`${via}：没勾也没写时「提交回答」不可点`, await ev(`document.querySelector('[data-testid="composer-answer-submit"]')?.disabled === true`))
    if (via === 'enter') await shot('form-composer-dark')
    await ev(`document.querySelector('[data-testid="v3-question-form"] .v3-qoption').click()`)
    if (via === 'picks') {
      await sleep(200)
      check('picks：勾了选项后「提交回答」可点', await ev(`document.querySelector('[data-testid="composer-answer-submit"]')?.disabled === false`))
      check('picks：卡片无底部说明，输入框内提示已选数量', await ev(`!document.querySelector('[data-testid="v3-question-answer-below"]') && !!document.querySelector('[data-answering] [data-placeholder*="已选 1 项"]')`))
      await ev(`document.querySelector('[data-testid="composer-input"]').focus()`)
      await sleep(1200)
      await pressEnter(cdp)
      await waitFor(`${answerOf}.includes('第二行左右各缩进半个键')`, 30000, 100)
      check('picks：输入框没字也能提交勾选', (await ev(answerOf)).includes('第二行左右各缩进半个键'))
      continue
    }
    await ev(`window.__yanStore.getState().insertIntoComposer('分词键保留不动')`)
    await waitFor(`document.querySelector('[data-testid="composer-input"]').innerText.includes('分词键保留不动')`)
    if (via === 'enter') {
      await ev(`document.querySelector('[data-testid="composer-input"]').focus()`)
      await sleep(1200)
      await pressEnter(cdp)
    } else {
      await ev(`document.querySelector('[data-testid="composer-answer-submit"]').click()`)
    }
    await waitFor(`${answerOf}.includes('分词键保留不动')`, 30000, 100)
    const answer = await ev(answerOf)
    check(`${via}：回答同时带勾选项与输入框文字`, answer.includes('第二行左右各缩进半个键') && answer.includes('分词键保留不动'), answer)
    await sleep(300)
    check(`${via}：提交后输入框清空`, await ev(`!document.querySelector('[data-testid="composer-input"]').innerText.trim()`))
    check(`${via}：没有另发一条用户消息`, await ev(`!window.__yanStore.getState().messages.some((m) => m.role === 'user' && (m.text ?? '').includes('分词键保留不动'))`))
  }
}
