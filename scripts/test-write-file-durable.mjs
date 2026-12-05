import './lib/test-isolate.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

await withTestDir('inkstone-durable-', async (root) => {
 const outfile = join(root, 'helper.mjs')
 const { writeFileDurable } = await importTestOutput({ entryPoints: ['src/main/write-file-durable.ts'], outfile })
 const file = join(root, 'owned.tmp')
 await writeFileDurable(file, '持久临时内容')
 assert.equal(await readFile(file, 'utf8'), '持久临时内容')
 await assert.rejects(writeFileDurable(file, '不得覆盖'), { code: 'EEXIST' })
 assert.equal(await readFile(file, 'utf8'), '持久临时内容')
 console.log('write-file-durable: 3 assertions passed (真实临时文件，不模拟断电)')
})
