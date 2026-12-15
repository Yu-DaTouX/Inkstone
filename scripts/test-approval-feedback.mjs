import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { importTestFile as compile } from './lib/test-bundle.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { build } from 'esbuild'

async function run() {
  await withTestDir('inkstone-approval-feedback-', async (dir) => {
    const approval = await compile('src/shared/approval.ts', join(dir, 'approval.mjs'))
    const consent = await compile('src/shared/tool-consent.ts', join(dir, 'tool-consent.mjs'))
    const move = await compile('src/main/session-move.ts', join(dir, 'session-move.mjs'))

    const calendar = { capability: 'calendar', action: 'update event', resource: 'work', device: 'd1', scene: 'local' }
    assert.equal(consent.consentVerdict(calendar).danger, null, 'declared operations outside danger categories carry no category')
    assert.ok(consent.consentVerdict(calendar).reason.length > 0)
    assert.equal('mode' in consent.consentVerdict(calendar), false, 'no verdict can auto-allow from past answers')
    assert.equal(consent.recordConsent, undefined, 'answers are no longer recorded for later auto-allow')
    const mail = { ...calendar, capability: 'mail', action: 'send' }
    assert.equal(consent.consentVerdict(mail).danger, '对外发送或发布', 'danger categories are labelled')

    assert.equal(approval.normalizeApprovalFeedback('  路径写错了  '), '路径写错了')
    assert.equal(approval.normalizeApprovalFeedback('   '), undefined)
    assert.equal(approval.normalizeApprovalFeedback(42), undefined)
    assert.equal(approval.normalizeApprovalFeedback('x'.repeat(700)).length, approval.APPROVAL_FEEDBACK_MAX)

    assert.equal(approval.denyFeedbackNote(undefined), '')
    assert.equal(approval.denyFeedbackNote('   '), '')
    assert.equal(
      approval.denyFeedbackNote('请不要删除 build 目录'),
      '用户拒绝了这次操作，并给出理由：请不要删除 build 目录。按这个理由调整做法；不要原样重试，也不要换途径绕过拒绝。'
    )

    assert.equal(approval.withDenyFeedback('用户拒绝移动，继续在当前文件夹工作。', undefined), '用户拒绝移动，继续在当前文件夹工作。')
    assert.equal(approval.withDenyFeedback('用户拒绝移动，继续在当前文件夹工作。', '  '), '用户拒绝移动，继续在当前文件夹工作。')
    assert.equal(
      approval.withDenyFeedback('用户拒绝移动，继续在当前文件夹工作。', '先看日志'),
      '用户拒绝移动，继续在当前文件夹工作。 用户拒绝了这次操作，并给出理由：先看日志。按这个理由调整做法；不要原样重试，也不要换途径绕过拒绝。'
    )

    assert.deepEqual(consent.consentFeedbackSummary('allow', '不该出现'), {})
    assert.deepEqual(consent.consentFeedbackSummary('deny', undefined), {})
    assert.deepEqual(consent.consentFeedbackSummary('deny', '   '), {})
    assert.deepEqual(consent.consentFeedbackSummary('deny', ' 换个模型 '), {
      feedback: '换个模型',
      message: '用户拒绝了这次操作，并给出理由：换个模型。按这个理由调整做法；不要原样重试，也不要换途径绕过拒绝。'
    })

    const deniedNote = approval.denyFeedbackNote('理由')
    assert.equal(deniedNote.includes('按这个理由调整做法'), true)
    assert.equal(deniedNote.endsWith('也不要换途径绕过拒绝。'), true)

    assert.equal(typeof move.movedSessionContinuationPrompt, 'function')

    console.log('approval feedback ok')
  })
}

await run()
