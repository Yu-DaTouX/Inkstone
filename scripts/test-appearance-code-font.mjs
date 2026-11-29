import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { CODE_FONT_FILE_ACCEPT, CODE_FONT_FILE_MAX_MIB, importCodeFontFile, getCodeFontFile } = await compile('src/renderer/src/lib/code-font-file.ts')
  ok(CODE_FONT_FILE_ACCEPT === '.ttf,.woff2', '文件选择器只列出支持的字体格式')
  const max = CODE_FONT_FILE_MAX_MIB * 1024 * 1024
  let reads = 0
  for (const [name, size] of [['fixture.exe', 4096], ['empty.ttf', 0], ['huge.WOFF2', max + 1]]) {
    await assert.rejects(importCodeFontFile({ name, size, arrayBuffer() { reads++; return new ArrayBuffer(size) } }), /Unsupported font file/)
  }
  ok(reads === 0 && getCodeFontFile() === null, '不支持、空或过大的文件不会被读取、存储或启用')
})
