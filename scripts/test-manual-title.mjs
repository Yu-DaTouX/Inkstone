import { runSuite } from './lib/test-suite.mjs'

export async function runManualTitleTests(ok, mod, dataDir) {
  const { setManualTitle, manualTitles, cachedTitles, fallbackTitle } = mod
  const { mkdir, readdir, readFile, rm, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')

  console.log('\n--- R04 手动标题：写盘结果必须如实返回 ---')

  {
    const res = await setManualTitle('sess-ok', '重构标题生成')
    ok(res.ok === true, '正常写入返回 ok', JSON.stringify(res))
    const all = await manualTitles()
    ok(all['sess-ok'] === '重构标题生成', '写入的名字能读回', JSON.stringify(all))
  }

  {
    const res = await setManualTitle('sess-ok', '   ')
    ok(res.ok === true, '清除也返回 ok', JSON.stringify(res))
    const all = await manualTitles()
    ok(!('sess-ok' in all), '清除后读不到该键', JSON.stringify(all))
  }

  {
    const file = join(dataDir, 'manual-titles.json')
    await rm(file, { recursive: true, force: true })
    await mkdir(file, { recursive: true })
    const failed = await setManualTitle('sess-bad', '写不进去')
    ok(failed.ok === false, '写盘失败时返回 ok:false', JSON.stringify(failed))
    ok(typeof failed.error === 'string' && failed.error.length > 0, '失败时带上原因', String(failed.error))
    let rejectedRead = false
    try { await manualTitles() } catch { rejectedRead = true }
    ok(rejectedRead, '读取故障明确报错，不把读失败伪装为空标题表')
    await rm(file, { recursive: true, force: true })
    const after = await manualTitles()
    ok(!('sess-bad' in after), '恢复读取后没有失败写入的名字', JSON.stringify(after))
  }

  {
    const res = await setManualTitle('sess-ok', '恢复写入')
    ok(res.ok === true, '目录恢复后写入重新成功', JSON.stringify(res))
    const all = await manualTitles()
    ok(all['sess-ok'] === '恢复写入', '恢复后的名字读得到', JSON.stringify(all))
  }
  {
    const ids = Array.from({ length: 12 }, (_, index) => `sess-race-${index}`)
    const results = await Promise.all(ids.map((id, index) => setManualTitle(id, `race title ${index}`)))
    ok(results.every((result) => result.ok), '并发保存手动标题全部返回成功', JSON.stringify(results))
    const all = await manualTitles()
    ok(ids.every((id, index) => all[id] === `race title ${index}`), '并发保存的手动标题全部留在文件里', JSON.stringify(all))
    await Promise.all(ids.map((id) => setManualTitle(id, '')))
    const cleared = await manualTitles()
    ok(ids.every((id) => !(id in cleared)), '并发清除也全部生效', JSON.stringify(cleared))
  }
  for (const [name, save, load] of [
    ['manual-titles.json', (id, title) => setManualTitle(id, title), manualTitles],
    ['titles.json', fallbackTitle, cachedTitles]
  ]) {
    // 断电后 NTFS 上常见的样子：长度还在，内容全是 NUL
    const raw = '\0'.repeat(64)
    await writeFile(join(dataDir, name), raw)
    const before = await load().catch((error) => error)
    ok(!(before instanceof Error) && !Object.keys(before).length, `${name} 损坏后仍能读，不让标题一直报错`, String(before))
    await save('sess-after-crash', '断电后新起的名字')
    const after = await load().catch((error) => error)
    ok(after['sess-after-crash'] === '断电后新起的名字', `${name} 损坏后还能存新标题`, String(after))
    const copies = (await readdir(dataDir)).filter((entry) => entry.startsWith(`${name}.corrupt-`))
    ok(copies.length === 1 && await readFile(join(dataDir, copies[0]), 'utf8') === raw, `${name} 的坏文件只留底一份`, copies.join())
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = await mkdtemp(join(tmpdir(), 'inkstone-manual-title-'))
  process.env.YAN_DATA_DIR = join(root, 'yan')
  try {
    await runManualTitleTests(ok, await compile('src/main/title.ts'), process.env.YAN_DATA_DIR)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
