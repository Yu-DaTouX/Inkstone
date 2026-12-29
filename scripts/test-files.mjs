import { runSuite } from './lib/test-suite.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { mkdir, writeFile } from 'node:fs/promises'

import { join } from 'node:path'

export async function runFileListingTests(ok, { listDir }) {
  await withTestDir('yan-files-', async (root) => {
    await mkdir(join(root, 'src', 'main'), { recursive: true })
    await mkdir(join(root, 'docs'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'ignored-package'), { recursive: true })
    await mkdir(join(root, '.git', 'objects'), { recursive: true })
    await writeFile(join(root, 'README.md'), '# Yan\n')
    await writeFile(join(root, 'src', 'main', 'agent.ts'), 'export const agent = true\n')
    await writeFile(join(root, 'src', 'main', 'agent.test.ts'), 'test\n')
    await writeFile(join(root, 'docs', 'readme.md'), '# docs\n')
    await writeFile(join(root, 'node_modules', 'ignored-package', 'agent.ts'), 'ignored\n')
    await writeFile(join(root, '.git', 'objects', 'agent'), 'ignored\n')

    const context = { cwd: root, projectId: 'project-test', generation: 7 }
    const listing = await listDir(root, '', false, context)
    const firstFile = listing.entries.findIndex((entry) => !entry.dir)
    ok(listing.status === 'ok', '文件树根层返回 ok 状态')
    ok(listing.request?.cwd === root && listing.request?.generation === 7, '文件树回显 cwd 与 generation')
    ok(firstFile >= 0 && listing.entries.slice(0, firstFile).every((entry) => entry.dir), '文件树目录排在文件前')
    ok(listing.skipped.includes('node_modules') && listing.skipped.includes('.git'), '文件树明确报告被隐藏的大型目录')

    const emptyDir = join(root, 'empty')
    await mkdir(emptyDir)
    const empty = await listDir(root, 'empty', false, context)
    ok(empty.status === 'empty' && empty.entries.length === 0, '文件树区分空目录')

    const missing = await listDir(root, 'does-not-exist', false, context)
    ok(missing.status === 'missing', '文件树区分不存在目录')
    const invalid = await listDir(root, '../', false, context)
    ok(invalid.status === 'invalid', '文件树拒绝越界路径')

    const manyDir = join(root, 'many')
    await mkdir(manyDir)
    await Promise.all(Array.from({ length: 505 }, (_, i) => writeFile(join(manyDir, `file-${String(i).padStart(3, '0')}.txt`), 'x')))
    const many = await listDir(root, 'many', false, context)
    ok(many.truncated && many.entries.length === 500 && many.totalEntries === 505, '文件树对过大目录有界截断并报告总数')
  })
}

await runSuite(import.meta.url, async (ok, compile) => {
  await runFileListingTests(ok, await compile('src/main/files.ts'))
})
