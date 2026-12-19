import './lib/test-isolate.mjs'
import { importTestFile } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'
import { join } from 'node:path'

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

await runSuite(import.meta.url, async (ok) => {
  await withTestDir('yan-search-signature-', async (dir) => {
    const { buildSearchSignature, signatureMayMatch } = await importTestFile(join(process.cwd(), 'src/main/session-search-signature.ts'), join(dir, 'signature.mjs'))

    // 固定种子的伪随机，失败时可复现
    let seed = 20261220
    const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32)
    const alphabet = [...'aAbBzZ中文砚台检索ßẞİıIiσςΣ😀éÉ0-_ ']
    const pick = () => alphabet[Math.floor(random() * alphabet.length)]
    const variants = [(s) => s, (s) => s.toUpperCase(), (s) => s.toLowerCase()]
    let checked = 0
    let missed = 0
    for (let round = 0; round < 400; round++) {
      const text = Array.from({ length: 20 + Math.floor(random() * 400) }, pick).join('')
      const words = buildSearchSignature(text)
      for (let probe = 0; probe < 12; probe++) {
        const start = Math.floor(random() * text.length)
        const piece = text.slice(start, start + 1 + Math.floor(random() * 6)).trim()
        if (!piece || /\s/.test(piece)) continue
        const token = variants[Math.floor(random() * variants.length)](piece)
        if (!new RegExp(escape(token), 'gi').test(text)) continue
        checked += 1
        if (!signatureMayMatch(words, [token])) missed += 1
      }
    }
    ok(checked > 1000 && missed === 0, `正则能匹配的词指纹不会排除（检查 ${checked} 个，漏判 ${missed} 个）`)

    const english = buildSearchSignature('The quick brown fox jumps over the lazy dog. '.repeat(200))
    ok(!signatureMayMatch(english, ['砚台']), '没有出现过的中文词被排除')
    ok(!signatureMayMatch(english, ['quartz']), '没有出现过的英文相邻字母被排除')
    ok(signatureMayMatch(english, ['QUICK', 'lazy']), '多个词都出现时判为可能命中')
    ok(!signatureMayMatch(english, ['quick', 'quartz']), '任一词不可能命中即排除')
    ok(signatureMayMatch(english, ['x']), '单字词按单字判断')
    ok(signatureMayMatch(english, []), '空查询不排除')
    const wide = buildSearchSignature('长'.repeat(500_000))
    ok(wide.byteLength <= 32 * 1024, `超长文本的指纹有上限（${wide.byteLength} 字节）`)
  })
})
