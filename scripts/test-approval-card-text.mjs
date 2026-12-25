import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const { approvalCardText } = await importTestBundle({
    stdin: { contents: `export * from './src/shared/approval'`, resolveDir: process.cwd(), loader: 'ts' }
  })
  const out = '写入项目之外的路径：'
  // danger-confirm 就是这样拼请求的：标题取第一条理由
  const text = (kind, reasons, detail) => approvalCardText({ kind, title: (reasons[0] ?? '标题').slice(0, 200), reasons, detail })
  const same = (actual, headline, reasons, label) => ok(JSON.stringify(actual) === JSON.stringify({ headline, reasons }), label, actual)

  same(text('danger', ['强推', '删除 stash'], 'git push -f'), '强推', ['删除 stash'], '标题就是第一条理由：正文只写其余的')
  same(text('outside', [out + 'D:\\other\\a.txt'], 'D:/other/a.txt\n\n内容'), '写入项目之外的路径', [], '路径已是详情第一行：标题和正文都不再写（斜杠方向不同也算同一路径）')
  same(text('outside', [out + 'D:/real.txt'], 'link/a.txt\n\nD:/real.txt'), out + 'D:/real.txt', [], '文件内容里写着真实目标：标题照样写出路径')
  same(text('outside', [out + 'D:/a.txt', out + 'D:/b.txt'], 'D:/a.txt'), '写入项目之外的路径', [out + 'D:/b.txt'], '还有别的目标路径：正文照写')
  same(text('outside', [out + 'D:/a.txt（删除）'], 'D:/a.txt'), out + 'D:/a.txt（删除）', [], '带删除的标题照写')
  same(text('outside', [out + 'D:/a.txt'], 'echo x > ../a.txt'), out + 'D:/a.txt', [], '命令里没有整条路径：标题照写')
  same(text('outside', [out + 'D:/a.txt'], undefined), out + 'D:/a.txt', [], '没有详情：标题照写')
  const long = '长'.repeat(100)
  same(text('danger', [long], 'x'), '长'.repeat(79) + '…', [long], '标题被截短：正文给全文')
  same(approvalCardText({ kind: 'mcp', title: '调用 MCP 工具', reasons: ['可能对外操作'], detail: '{}' }), '调用 MCP 工具', ['可能对外操作'], '标题和理由不同：都写')
})
