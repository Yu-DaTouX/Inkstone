import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const result = await build({
  stdin: {
    contents: "export { flattenNativeTree } from './native-session'",
    resolveDir: fileURLToPath(new URL('../src/shared/', import.meta.url))
  },
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  legalComments: 'none',
  write: false
})
const output = new URL('../resources/pi-extensions/generated/native-session-tree.mjs', import.meta.url)
const expected = result.outputFiles[0].text.replace(/^\/\/ [^\n]*\n/gm, '')
if (process.argv.includes('--check')) {
  const current = await readFile(output, 'utf8').catch(() => '')
  if (current.replace(/\r\n/g, '\n') !== expected) throw new Error('请运行 node scripts/build-native-session-tree.mjs 更新 pi 的会话树投影')
} else {
  await writeFile(output, expected, 'utf8')
}
