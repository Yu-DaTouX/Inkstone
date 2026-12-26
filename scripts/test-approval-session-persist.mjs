import './lib/test-isolate.mjs'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/approval'
        export * from './src/main/approval-session-grants'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const dir = mkdtempSync(join(tmpdir(), 'inkstone-grants-persist-'))
  try {
    const file = join(dir, 'grants.json')
    const outDir = join(dir, 'outside-project')
    let now = 1_700_000_000_000

    const reqWrite = {
      id: 'r1',
      sessionId: 'sess-alpha',
      kind: 'outside',
      tool: 'write',
      title: '写入项目外目录',
      detail: join(outDir, 'a.txt'),
      reasons: [`写入项目之外的路径：${outDir}`],
      cwd: dir,
      rememberDirs: [outDir],
      canRemember: true,
      createdAt: now
    }

    const reqDelete = {
      ...reqWrite,
      id: 'r2',
      kind: 'delete',
      title: '删除文件',
      reasons: ['删除项目外文件']
    }

    const reqOutsideDelete = {
      ...reqWrite,
      id: 'r3',
      reasons: [`写入项目之外的路径：${outDir}（删除）`]
    }

    const reqSecret = {
      ...reqWrite,
      id: 'r4',
      kind: 'danger',
      tool: 'bash',
      title: '读取保存的凭据',
      reasons: ['命令可能读取模型凭据与 API Key']
    }

    const reqNoSession = {
      ...reqWrite,
      id: 'r5',
      sessionId: undefined
    }

    const first = new m.ApprovalSessionGrants({ persistFile: file, now: () => now })
    ok(first.grant('run:1', reqWrite) === true, '允许普通项目外写文件按会话授权')
    ok(first.grant('run:1', reqDelete) === true, '删除操作在当次会话内存内可记录，但不应跨重启持久化')
    ok(first.grant('run:1', reqOutsideDelete) === true, '带（删除）标记的项目外操作当次内存记录')
    ok(first.grant('run:1', reqSecret) === true, '涉及凭据的操作绝不持久化')
    ok(first.grant('run:1', reqNoSession) === true, '无 sessionId 的临时授权仅驻内存')

    // 模拟应用重启：全新的 ApprovalSessionGrants 实例加载同一文件
    const restarted = new m.ApprovalSessionGrants({ persistFile: file, now: () => now })
    ok(restarted.allows('run:new', reqWrite) === true, '重启后同一 sessionId 的普通项目外写授权仍然有效')
    ok(restarted.allows('run:new', { ...reqWrite, sessionId: 'sess-other' }) === false, '不同 sessionId 不共享持久化授权')
    ok(restarted.allows('run:new', { ...reqWrite, subagentId: 'sub-1' }) === false, '子代理不继承持久化会话授权')
    ok(restarted.allows('run:new', reqDelete) === false, '删除操作重启后必须重新审批')
    ok(restarted.allows('run:new', reqOutsideDelete) === false, '带（删除）的项目外操作重启后必须重新审批')
    ok(restarted.allows('run:new', reqSecret) === false, '涉及凭据/密钥的操作重启后必须重新审批')
    ok(restarted.allows('run:new', reqNoSession) === false, '无 sessionId 的授权重启后失效')

    for (const reason of ['Git 强制推送，会覆盖远端历史', '发布 npm 包（对外发布）', '格式化或直接写磁盘', '还原整个工作区，会丢弃未提交的改动', '某条以后新增、没有关键词的规则']) {
      const danger = { ...reqWrite, id: reason, kind: 'danger', tool: 'bash', title: '执行命令', detail: 'some command', reasons: [reason], rememberDirs: undefined }
      ok(first.grant('run:1', danger) && first.allows('run:1', danger), `当次会话内允许：${reason}`)
      ok(!new m.ApprovalSessionGrants({ persistFile: file, now: () => now }).allows('run:new', danger), `重启后重新审批：${reason}`)
    }

    // 超过 30 天 TTL 自动失效
    const expired = new m.ApprovalSessionGrants({ persistFile: file, now: () => now + 31 * 24 * 60 * 60 * 1000 })
    ok(expired.allows('run:new', reqWrite) === false, '超过 30 天 TTL 的持久化授权自动过期')

    // 主动撤销会话授权
    ok(restarted.revokeSession('sess-alpha') === true, '可按 sessionId 撤销持久化授权')
    const afterRevoke = new m.ApprovalSessionGrants({ persistFile: file, now: () => now })
    ok(afterRevoke.allows('run:new', reqWrite) === false, '撤销后重启不再放行')

    const other = { ...reqWrite, id: 'r9', sessionId: 'sess-other' }
    first.grant('run:2', other)
    const listed = first.listSession('sess-alpha')
    ok(listed.length > 1 && listed.some((item) => item.tool === reqWrite.tool && item.what.includes(reqWrite.rememberDirs[0])), '列出会话里还有效的授权，含只驻内存的', JSON.stringify(listed))
    ok(first.revokeSession('sess-alpha') && first.listSession('sess-alpha').length === 0, '撤销后列表清空')
    ok(!first.allows('run:1', reqWrite) && !first.allows('run:1', reqDelete), '正在运行的会话也立即重新审批')
    ok(first.allows('run:2', other), '不影响别的会话')

    const stuck = new m.ApprovalSessionGrants({ persistFile: file, now: () => now })
    stuck.grant('run:3', reqWrite)
    rmSync(file, { force: true })
    mkdirSync(file)
    ok(!stuck.revokeSession('sess-alpha') && stuck.listSession('sess-alpha').length === 1, '写盘失败时如实报告没撤掉')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
