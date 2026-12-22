import { DatabaseSync } from 'node:sqlite'
import { runSuite } from './lib/test-suite.mjs'

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

await runSuite(import.meta.url, async (ok, compile) => {
  const { indexTerms, matchExpression } = await compile('src/main/session-index-terms.ts')
  const db = new DatabaseSync(':memory:')
  db.exec("create virtual table term using fts5(body, content='', contentless_delete=1, tokenize='ascii')")
  const add = db.prepare('insert into term(rowid, body) values (?, ?)')
  const find = db.prepare('select rowid from term where term match ? order by rowid')
  const rowsOf = (token) => find.all(matchExpression(token)).map((row) => row.rowid)

  // 固定种子的伪随机，失败时可复现
  let seed = 20261222
  const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32)
  const alphabet = [...'aAbBzZ019中文砚台检索éÉσΣ😀🀄 -_."\'*()\\/:<>\t']
  const pick = () => alphabet[Math.floor(random() * alphabet.length)]
  const texts = Array.from({ length: 300 }, () => Array.from({ length: 5 + Math.floor(random() * 60) }, pick))
  texts.forEach((chars, i) => add.run(i, indexTerms(chars.join(''))))
  let checked = 0
  const wrong = []
  for (let round = 0; round < 3000; round++) {
    const source = texts[Math.floor(random() * texts.length)]
    const start = Math.floor(random() * source.length)
    const token = source.slice(start, start + 1 + Math.floor(random() * 5)).join('').trim()
    if (!token || /\s/.test(token)) continue
    const probe = random() < 0.5 ? token.toUpperCase() : token.toLowerCase()
    const expected = texts.flatMap((chars, i) => (new RegExp(escape(probe), 'iu').test(chars.join('')) ? [i] : []))
    checked += 1
    if (JSON.stringify(rowsOf(probe)) !== JSON.stringify(expected)) wrong.push(probe)
  }
  ok(checked > 1500 && wrong.length === 0, `任意片段的命中与逐条正则比对一致（检查 ${checked} 个）`, wrong.slice(0, 5).join(' | '))

  add.run(1000, indexTerms('今天你好 吗'))
  ok(rowsOf('你好').includes(1000) && rowsOf('好').includes(1000), '两字词与单字都能命中')
  ok(!rowsOf('好吗').includes(1000), '空白两侧的字不会拼成一个词')
  db.close()
})
