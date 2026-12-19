import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

const { changeDraft, draftKey, finishSend, moveDraft } = await importTestBundle({
  entryPoints: ['src/web-remote/src/api/composer-drafts.ts']
})

const first = draftKey(null)
const chat = draftKey('s1')
const answer = draftKey('s1', 'question')
const other = draftKey('s2')
const image = { mimeType: 'image/png', data: 'example' }
const sent = { text: '第一行\n第二行', images: [image] }
let drafts = changeDraft(new Map(), first, () => ({ ...sent, sending: true }))
drafts = moveDraft(drafts, first, chat)
assert.equal(drafts.has(first), false, '创建会话后不遗留空白页草稿')
drafts = changeDraft(drafts, chat, d => finishSend(d, sent, false))
assert.deepEqual(drafts.get(chat), { ...sent, sending: false }, '失败时保留原文和附件')

drafts = changeDraft(drafts, answer, d => ({ ...d, text: '只回答问题' }))
drafts = changeDraft(drafts, other, d => ({ ...d, text: '另一个会话' }))
const before = drafts
drafts = changeDraft(drafts, chat, d => ({ ...d, text: '新输入' }))
drafts = changeDraft(drafts, chat, d => finishSend(d, sent, true))
assert.equal(before.get(chat).text, sent.text)
assert.equal(drafts.get(chat).text, '新输入', '迟到的发送回执不能清空新输入')
assert.equal(drafts.get(chat).images.length, 0)
assert.equal(drafts.get(answer).text, '只回答问题')
assert.equal(drafts.get(other).text, '另一个会话')
drafts = changeDraft(drafts, answer, d => finishSend(d, d, true))
assert.equal(drafts.has(answer), false, '已提交的空草稿被释放')
assert.equal(drafts.size, 2)
console.log('移动网页草稿隔离、首发迁移、失败保留与迟到回执通过')
