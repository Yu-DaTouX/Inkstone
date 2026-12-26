;(async () => {
  const { byTestId: q, checkLines, until, untilAsync } = window.__yanProbe
  const out = []
  const check = checkLines(out, true)
  const store = window.__yanStore
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  if (!check(await until(() => store.getState().session && q('composer-v3'), 5000), '会话与输入框就绪')) return out.join('\n')
  const sessions = await window.yan.listSessions()
  const target = sessions.find(item => item.id.startsWith('yan-plain-fixture'))
  const other = sessions.find(item => item.id.startsWith('yan-bulk-fixture'))
  const plain = sessions.find(item => item.id.startsWith('yan-family'))
  if (!check(target && other && plain, '找到夹具会话')) return out.join('\n')
  const count = async id => (await window.yan.sessionGrants(id)).length
  check(await count(target.id) === 2 && await count(other.id) === 2, '重启后读回落盘授权')

  await store.getState().switchSession(plain.path)
  if (!check(await until(() => q('v3-sessionbar'), 4000), '会话详情已打开')) return out.join('\n')
  const openEnvironment = async () => {
    if (!await until(() => q('wb-rail-environment'), 4000)) return
    if (!q('wb-ov-path') && !q('wb-rail-local')) q('wb-rail-environment').querySelector('button[aria-expanded="false"]')?.click()
    await until(() => q('wb-ov-path') || q('wb-rail-local'), 2000)
  }
  await openEnvironment()
  check(!q('wb-rail-grants'), '没有授权的会话不显示这一行')

  await store.getState().switchSession(target.path)
  await openEnvironment()
  if (!check(await until(() => q('wb-rail-grants')?.textContent.includes('2 项'), 6000), '显示授权数量', q('wb-rail-grants')?.textContent)) return out.join('\n')
  const row = q('wb-rail-grants')
  const label = row.querySelector('.ui-rail-row__label')
  check(row.title.includes('yan-grant-fixture') && row.title.includes('bash'), '悬停能看到具体放行了什么', JSON.stringify(row.title))
  check(label.scrollWidth <= label.clientWidth + 1 && row.scrollWidth <= row.clientWidth + 1, '文字不截断不溢出', `${label.scrollWidth}/${label.clientWidth}`)
  row.scrollIntoView({ block: 'nearest' })
  await wait(5000)

  q('wb-rail-grants-revoke').click()
  check(await until(() => !q('wb-rail-grants'), 3000), '点撤销后这一行消失')
  check(await untilAsync(async () => await count(target.id) === 0, 2000), '主进程里的授权已清空')
  check(await count(other.id) === 2, '别的会话不受影响')
  await wait(2500)
  await store.getState().switchSession(other.path)
  await openEnvironment()
  check(await until(() => q('wb-rail-grants')?.textContent.includes('2 项'), 6000), '切到别的会话显示它自己的授权')
  return out.join('\n')
})()
