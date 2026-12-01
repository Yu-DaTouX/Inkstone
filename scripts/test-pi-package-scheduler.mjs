import './lib/test-isolate.mjs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runPiPackageSchedulerTests(ok, {
    AcquisitionService: (await compile('src/main/capabilities/acquisition-service.ts')).AcquisitionService,
    PiPackageActivationScheduler: (await compile('src/main/capabilities/pi-package-scheduler.ts')).PiPackageActivationScheduler
  })
  const { createPiPackageActivationHostPorts } = await compile('src/main/capabilities/pi-package-activation-host.ts')
  const snapshot = { id: 'runner-a', generation: 1, cwd: 'C:/project-a', sessionFile: 'C:/sessions/original.jsonl', projectId: 'project-a', ready: true, busy: false }
  const target = { runnerId: snapshot.id, cwd: snapshot.cwd, sessionFile: snapshot.sessionFile, projectId: snapshot.projectId }
  let current = { ...snapshot, generation: 2 }
  const restarted = []
  const ports = createPiPackageActivationHostPorts({ runners: {
    activationSnapshot: () => current,
    async restartOne(id) { restarted.push(id); return { ok: true } }
  } })
  ok(!(await ports.restartRunner(target, snapshot)).ok && restarted.length === 0, '同 ID 的 runner 已换代时，不按旧快照再次重载')
  current = { ...snapshot }
  ok((await ports.restartRunner(target, snapshot)).ok && restarted.join() === snapshot.id, '原 ID 与代次均一致时允许定向重载')

  const dir = await mkdtemp(join(tmpdir(), 'yan-package-active-path-'))
  try {
    const packageDir = join(dir, 'package')
    await mkdir(packageDir)
    await writeFile(join(packageDir, 'package.json'), '{"name":"hooks-only","version":"1.0.0"}')
    const tx = { piPackageTarget: { ...target, packageName: 'hooks-only', packageVersion: '1.0.0' } }
    const hookPath = join(packageDir, 'hooks.js')
    let paths = [hookPath]
    let changesGeneration = false
    const agent = {
      getState: () => ({ sessionFile: target.sessionFile }),
      async runtimePackagePaths() {
        if (changesGeneration) current = { ...current, generation: current.generation + 1 }
        return paths
      }
    }
    const host = createPiPackageActivationHostPorts({
      listPackages: () => ({ ok: true, entries: [{ scope: 'project', name: 'hooks-only', version: '1.0.0', installed: true, path: packageDir }] }),
      runners: { activationSnapshot: () => current, agentOf: () => agent }
    })
    ok((await host.verifyActive(tx)).ok, '已加载的扩展文件可以证明包生效，不需要注册斜杠命令')
    paths = [join(dir, 'package-other', 'hooks.js')]
    ok(!(await host.verifyActive(tx)).ok, '同名前缀但不在包目录的扩展不能证明生效')
    paths = [hookPath]
    changesGeneration = true
    ok(!(await host.verifyActive(tx)).ok, '核对资源期间 runner 换代不使用旧结果')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

export async function runPiPackageSchedulerTests(ok, { AcquisitionService, PiPackageActivationScheduler }) {
  const root = await mkdtemp(join(tmpdir(), 'yan-pi-package-scheduler-'))
  const at = '2026-09-20T12:00:00.000Z'
  const sourceHead = 'b'.repeat(40)

  const makeTransaction = async (service, suffix = 'a', runnerGeneration = 1) => {
    const tx = await service.begin({
      planId: `plan-${suffix}`,
      planRevision: 2,
      candidateId: `npm:@fixture/${suffix}@1.2.3`,
      digest: `digest-${suffix}`,
      projectId: 'project-a',
      at
    })
    const pending = await service.markBoundary(tx.operationId, '等调度', at)
    await service.bindPiPackageTarget(tx.operationId, {
      runnerId: 'runner-a',
      runnerGeneration,
      cwd: 'C:/project-a',
      sessionFile: 'C:/sessions/original.jsonl',
      projectId: 'project-a',
      goalId: 'goal-original',
      goalRevision: 7,
      sourceHead,
      continueId: tx.operationId,
      packageName: `@fixture/${suffix.replace(/[^A-Za-z0-9._-]/g, '-')}`,
      packageVersion: '1.2.3'
    })
    return pending
  }

  const makePorts = (overrides = {}) => {
    const calls = []
    const runner = {
      id: 'runner-a',
      generation: 1,
      cwd: 'c:/PROJECT-A/',
      sessionFile: 'C:/sessions/original.jsonl',
      projectId: 'project-a',
      ready: true,
      busy: false
    }
    let installed = false
    let active = false
    const ports = {
      async authorization() { calls.push('authorization'); return { allowLifecycleScripts: false } },
      async isTrusted() { calls.push('trust'); return true },
      async sourceHead() { calls.push('head'); return sourceHead },
      async runner() { calls.push('runner'); return { ...runner } },
      cwdBusy() { calls.push('cwd-busy'); return runner.busy },
      async verifyStaged() { calls.push('staged'); return { ok: true, problems: [] } },
      async verifyInstalled() {
        calls.push('installed-check')
        return { ok: true, installed, ...(installed ? { path: 'C:/project-a/.pi/npm/fixture' } : {}), problems: [] }
      },
      async smoke() { calls.push('smoke'); return { ok: true, problems: [] } },
      async install(_tx, grant) {
        calls.push(`install:scripts=${grant.allowLifecycleScripts}`)
        installed = true
        return { ok: true }
      },
      async restartRunner() {
        calls.push('restart')
        runner.generation += 1
        active = true
        return { ok: true }
      },
      async verifyActive() { calls.push('active'); return { ok: active, problems: active ? [] : ['包尚未在 runner 加载'] } },
      ...overrides
    }
    return {
      ports,
      calls,
      runner,
      setInstalled: (value) => { installed = value },
      setActive: (value) => { active = value }
    }
  }

  try {
    {
      const service = new AcquisitionService({ root: join(root, 'success') })
      const tx = await makeTransaction(service)
      const fake = makePorts({
        async smoke() {
          fake.calls.push('smoke')
          const loading = await service.get(tx.operationId)
          const detail = loading?.history.at(-1)?.detail
          ok(detail?.includes('临时环境加载验证') && detail.includes('非操作系统沙箱'), '加载提示：执行扩展前不宣称沙箱隔离')
          return { ok: true, problems: [] }
        },
        async install(_tx, grant) {
          fake.calls.push(`install:scripts=${grant.allowLifecycleScripts}`)
          const verifying = await service.get(tx.operationId)
          ok(verifying?.history.at(-1)?.detail?.includes('临时环境加载验证（smoke）通过'), '加载提示：通过只表示临时环境加载验证通过')
          fake.setInstalled(true)
          return { ok: true }
        }
      })
      const scheduler = new PiPackageActivationScheduler(service, fake.ports)
      const [result] = await scheduler.tick()
      ok(result.state === 'resumed', '调度闭环：待边界事务经 smoke / 安装 / 定向重载后 resumed', result.detail)
      ok((await service.get(tx.operationId))?.attempts === 0, '调度闭环：pending-boundary 续接不额外计安装 attempt')
      ok(fake.calls.indexOf('smoke') < fake.calls.indexOf('install:scripts=false'), '调度闭环：禁用 lifecycle 时仍先加载验证，后执行安装')
      ok(fake.calls.filter((call) => call === 'restart').length === 1, '调度闭环：只定向重载目标一次')
      ok((await service.get(tx.operationId))?.receipt?.verification === 'smoke-passed', '调度闭环：receipt 记录真实 smoke 级别')
    }

    for (const [name, override, expected] of [
      ['runner 忙碌', { cwdBusy: () => true }, '等待目标项目全部 runner 空闲'],
      ['授权缺失', { authorization: async () => null }, '精确候选 / 指纹 / 项目授权已撤销或不可读'],
      ['sourceHead 漂移', { sourceHead: async () => 'c'.repeat(40) }, '项目 sourceHead 已变化']
    ]) {
      const service = new AcquisitionService({ root: join(root, `defer-${name}`) })
      await makeTransaction(service, `defer-${name}`)
      const fake = makePorts(override)
      if (name === 'runner 忙碌') fake.runner.busy = true
      const scheduler = new PiPackageActivationScheduler(service, fake.ports)
      const result = await scheduler.schedule((await service.list())[0].operationId)
      ok(result.state === 'deferred' && result.detail.includes(expected), `前置门禁：${name} 时事务保持待处理`, result.detail)
      ok(!fake.calls.some((call) => call === 'smoke' || call.startsWith('install:') || call === 'restart'), `前置门禁：${name} 时没有运行包代码 / 安装 / 重启`)
    }

    for (const stage of ['acquiring', 'verifying']) {
      const service = new AcquisitionService({ root: join(root, `resume-${stage}`) })
      const tx = await makeTransaction(service, `resume-${stage}`)
      await service.markAcquiring(tx.operationId, 'resume fixture', at)
      if (stage === 'verifying') await service.markVerifying(tx.operationId, 'smoke passed', at)
      const fake = makePorts({ async verifyStaged() { return { ok: false, problems: ['staged content changed'] } } })
      const scheduler = new PiPackageActivationScheduler(service, fake.ports)
      const result = await scheduler.schedule(tx.operationId)
      ok(result.state === 'failed' && result.detail.includes('staged content changed'), `恢复 ${stage}：暂存内容变化时明确停止`, result.detail)
      ok(!fake.calls.some((call) => call === 'smoke' || call.startsWith('install:')), `恢复 ${stage}：不试跑、不安装未通过复核的内容`)
    }

    for (const stage of ['acquiring', 'verifying']) {
      const service = new AcquisitionService({ root: join(root, `revoked-${stage}`) })
      const tx = await makeTransaction(service, `revoked-${stage}`)
      await service.markAcquiring(tx.operationId, 'resume fixture', at)
      if (stage === 'verifying') await service.markVerifying(tx.operationId, 'smoke passed', at)
      let authorized = true
      const fake = makePorts({
        async authorization() { return authorized ? { allowLifecycleScripts: false } : null },
        async verifyStaged() { authorized = false; return { ok: true, problems: [] } }
      })
      const scheduler = new PiPackageActivationScheduler(service, fake.ports)
      const result = await scheduler.schedule(tx.operationId)
      ok(result.state === 'deferred', `阶段 ${stage}：校验中撤销授权时保留待处理事务`, result.detail)
      ok(!fake.calls.some((call) => call === 'smoke' || call.startsWith('install:')), `阶段 ${stage}：不使用已撤销的授权试跑或安装`)
    }

    {
      const service = new AcquisitionService({ root: join(root, 'smoke-fail') })
      const tx = await makeTransaction(service, 'smoke-fail')
      const fake = makePorts({ async smoke() { return { ok: false, problems: ['未发现包内 Skill'] } } })
      const scheduler = new PiPackageActivationScheduler(service, fake.ports)
      const result = await scheduler.schedule(tx.operationId)
      ok(result.state === 'failed' && result.detail.includes('临时环境加载验证（smoke）未通过：未发现包内 Skill'), 'smoke 失败：事务如实报告临时环境加载失败')
      ok(!fake.calls.some((call) => call.startsWith('install:') || call === 'restart'), 'smoke 失败：没有安装或重启')
    }

    {
      const service = new AcquisitionService({ root: join(root, 'recover') })
      const tx = await makeTransaction(service, 'recover')
      await service.markAcquiring(tx.operationId, 'recover fixture', at)
      await service.markVerifying(tx.operationId, 'smoke passed', at)
      await service.activate({
        operationId: tx.operationId,
        receipt: {
          planId: tx.planId,
          planRevision: tx.planRevision,
          candidateId: tx.candidateId,
          digest: tx.digest,
          scope: 'project-managed',
          projectId: tx.projectId,
          installedPaths: ['C:/project-a/.pi/npm/fixture'],
          verification: 'smoke-passed'
        },
        verify: async () => ({ ok: true, problems: [] }),
        at
      })
      const fake = makePorts()
      fake.runner.generation = 2
      fake.setInstalled(true)
      fake.setActive(true)
      const scheduler = new PiPackageActivationScheduler(service, fake.ports)
      const result = await scheduler.schedule(tx.operationId)
      ok(result.state === 'resumed', '崩溃恢复：已重载 runner 且包已生效时可补记 resumed')
      ok(!fake.calls.includes('restart'), '崩溃恢复：不重复重启 runner')
    }

    {
      const service = new AcquisitionService({ root: join(root, 'cold-recover') })
      const tx = await makeTransaction(service, 'cold-recover', 4)
      await service.markAcquiring(tx.operationId, 'recover fixture', at)
      await service.markVerifying(tx.operationId, 'smoke passed', at)
      await service.activate({
        operationId: tx.operationId,
        receipt: {
          planId: tx.planId,
          planRevision: tx.planRevision,
          candidateId: tx.candidateId,
          digest: tx.digest,
          scope: 'project-managed',
          projectId: tx.projectId,
          installedPaths: ['C:/project-a/.pi/npm/fixture'],
          verification: 'smoke-passed'
        },
        verify: async () => ({ ok: true, problems: [] }),
        at
      })
      const fake = makePorts()
      fake.runner.id = 'runner-recovered'
      fake.setInstalled(true)
      fake.setActive(true)
      const scheduler = new PiPackageActivationScheduler(service, fake.ports)
      const result = await scheduler.schedule(tx.operationId)
      ok(result.state === 'resumed', '冷启动恢复：按原 cwd / session / project 身份接受新 runner id 与重置代次')
      ok(!fake.calls.includes('restart'), '冷启动恢复：包已在新实例生效时不再重载')
    }

    {
      const service = new AcquisitionService({ root: join(root, 'single-flight') })
      const tx = await makeTransaction(service, 'single-flight')
      const fake = makePorts()
      const scheduler = new PiPackageActivationScheduler(service, fake.ports)
      const first = scheduler.schedule(tx.operationId)
      const second = scheduler.schedule(tx.operationId)
      ok(first === second, '并发唤醒：同 operationId 合并为同一调度 Promise')
      const results = await Promise.all([first, second])
      ok(results.every((result) => result.state === 'resumed'), '并发唤醒：只执行一次且终态一致')
      ok(fake.calls.filter((call) => call === 'restart').length === 1, '并发唤醒：没有重复重启')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
