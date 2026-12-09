import './lib/test-isolate.mjs'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const sha1 = (s) => createHash('sha1').update(s).digest('hex')

export async function runAttachmentTests(ok, { attachmentStem, attachmentsUsage, listSessionFiles, pruneAttachments, referencedAttachmentNames }) {

  console.log('\n--- 图片附件：占用与清理 ---')

  const root = mkdtempSync(join(tmpdir(), 'yan-attach-test-'))
  try {
    ok(attachmentStem('deadbeef.png') === 'deadbeef', '文件名去掉后缀就是内容 sha1')
    ok(attachmentStem('noext') === 'noext', '没有后缀也原样返回')

    const dir = join(root, 'attachments')
    const empty = attachmentsUsage(dir)
    ok(empty.files === 0 && empty.bytes === 0, '目录不存在时占用为 0')
    ok(!existsSync(dir), '统计占用不创建目录')

    mkdirSync(dir, { recursive: true })
    const used = sha1('USED')
    const stale = sha1('STALE')
    writeFileSync(join(dir, `${used}.png`), Buffer.from('USED'))
    writeFileSync(join(dir, `${stale}.png`), Buffer.from('STALEDATA'))
    const usage = attachmentsUsage(dir)
    ok(usage.files === 2 && usage.bytes === 13, '占用统计数出文件数与字节数')

    const sessions = join(root, 'sessions')
    ok(listSessionFiles(join(root, 'missing-sessions')).length === 0, '会话目录不存在时列举为空（不报错）')
    mkdirSync(join(sessions, 'a', 'b'), { recursive: true })
    writeFileSync(join(sessions, 'a', 'b', 'one.jsonl'), '')
    writeFileSync(join(sessions, 'two.jsonl'), '')
    writeFileSync(join(sessions, 'skip.txt'), '')
    ok(listSessionFiles(sessions).length === 2, '只收 .jsonl（嵌套目录也要走到）')

    writeFileSync(
      join(sessions, 'a', 'b', 'one.jsonl'),
      [
        JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }),
        JSON.stringify({
          type: 'message',
          message: { role: 'user', content: [{ type: 'image', data: 'USED', mimeType: 'image/png' }] }
        }),
        JSON.stringify({
          type: 'message',
          message: { role: 'toolResult', content: [{ type: 'image', data: 'TOOL', mimeType: 'image/png' }] }
        })
      ].join('\n')
    )
    const referenced = await referencedAttachmentNames(listSessionFiles(sessions))
    ok(referenced.has(sha1('USED')), '用户消息里的图算引用')
    ok(referenced.has(sha1('TOOL')), '工具结果里的图也算引用')
    ok(!referenced.has(stale), '没有会话引用的附件不在集合里')
    const invalid = join(sessions, 'invalid.jsonl')
    writeFileSync(invalid, '{ broken JSON')
    let rejected = false
    try { await referencedAttachmentNames([invalid]) } catch { rejected = true }
    ok(rejected, '历史损坏时停止扫描，不能以不完整引用集合删除附件')
    rejected = false
    try { await referencedAttachmentNames([join(root, 'missing.jsonl')]) } catch { rejected = true }
    ok(rejected, '历史文件读取失败时停止扫描')
    writeFileSync(invalid, '{ "message": { "content": [{ "type" : "image", "data" : "SPACED" }] } }')
    ok((await referencedAttachmentNames([invalid])).has(sha1('SPACED')), '合法 JSON 的空白不影响图片引用识别')
    const unicodeSep = join(root, 'unicode-sep.jsonl')
    writeFileSync(unicodeSep, JSON.stringify({ message: { content: [{ type: 'text', text: 'line\u2028break\u2029here' }, { type: 'image', data: 'UNI_IMG' }] } }) + '\n', 'utf8')
    ok((await referencedAttachmentNames([unicodeSep])).has(sha1('UNI_IMG')), '包含未转义 U+2028/U+2029 的合法 JSONL 行不会被误拆成损坏行')
    const concurrent = await pruneAttachments(dir, referenced, { before: 0 })
    ok(concurrent.removed === 0 && readdirSync(dir).length === 2, '扫描后新增或改动的附件不能被清理')

    const dry = await pruneAttachments(dir, referenced, { dryRun: true })
    ok(dry.removed === 1 && dry.kept === 1, 'dryRun 报告会删几个、留几个')
    ok(existsSync(join(dir, `${stale}.png`)), 'dryRun 不真的删')

    const res = await pruneAttachments(dir, referenced)
    ok(res.removed === 1 && res.bytes === Buffer.from('STALEDATA').length, '删掉未被引用的附件并报告释放量')
    ok(!existsSync(join(dir, `${stale}.png`)), '未被引用的文件真的消失')
    ok(existsSync(join(dir, `${used}.png`)), '仍被会话引用的附件留着')
    ok(readdirSync(dir).length === 1, '清理后目录只剩被引用的那份')

    utimesSync(join(dir, `${used}.png`), new Date(2000, 0, 1), new Date(2000, 0, 1))
    const again = await pruneAttachments(dir, referenced)
    ok(again.removed === 0 && existsSync(join(dir, `${used}.png`)), '很旧的附件只要还被引用就不删')

    writeFileSync(join(dir, 'trashme.png'), 'X')
    const trashed = []
    const viaTrash = await pruneAttachments(dir, referenced, { trash: async (file) => { trashed.push(file) } })
    ok(viaTrash.removed === 1 && trashed.length === 1 && trashed[0].endsWith('trashme.png') && existsSync(join(dir, 'trashme.png')), '注入回收站时不直接删除，交给回收站处理')
    const failing = await pruneAttachments(dir, referenced, { trash: async () => { throw new Error('busy') } })
    ok(failing.removed === 0, '回收站失败时不计入已清理，也不退回直接删除')
    rmSync(join(dir, 'trashme.png'))

    const missing = await pruneAttachments(join(root, 'nope'), referenced)
    ok(missing.removed === 0 && missing.kept === 0, '目录不存在时清理空转')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  await runAttachmentTests(ok, await compile('src/main/attachments.ts'))
})
