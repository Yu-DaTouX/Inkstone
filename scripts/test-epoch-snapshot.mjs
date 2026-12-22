import './lib/test-isolate.mjs'
import fs from 'node:fs/promises'
import vm from 'node:vm'
import ts from 'typescript'
import { fileURLToPath } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

export async function runEpochSnapshotTests(ok) {
  const indexFile = fileURLToPath(new URL('../src/main/index.ts', import.meta.url))
  const source = await fs.readFile(indexFile, 'utf8')
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
  const pickDecl = (name) => {
    const node = sf.statements.find(
      (n) => ts.isVariableStatement(n) && n.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)
    )
    if (!node) throw new Error('Missing declaration ' + name)
    return node.getText(sf)
  }
  const fn = sf.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'scheduleEpochSnapshots')
  if (!fn) throw new Error('Missing scheduleEpochSnapshots')
  const code = ts.transpileModule(
    [pickDecl('publishedRunnerGenerations'), pickDecl('epochSnapshotScheduled'), fn.getText(sf),
      'globalThis.testScheduleEpochSnapshots = scheduleEpochSnapshots;'].join('\n'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
  ).outputText

  const statuses = []
  const pushed = []
  const switching = new Set()
  const context = {
    runners: { statuses: () => statuses.map((s) => ({ id: s.id, generation: s.generation })), isSwitching: (id) => switching.has(id) },
    pushRunnerSnapshot: (id) => pushed.push(id),
    queueMicrotask
  }
  vm.createContext(context)
  vm.runInContext(code, context)
  const tick = () => new Promise((resolve) => queueMicrotask(resolve))

  statuses.push({ id: 'r1', generation: 1 }, { id: 'r2', generation: 5 })
  context.testScheduleEpochSnapshots()
  await tick()
  await tick()
  ok(pushed.length === 0, '首次观察只登记代次，不重复推快照', JSON.stringify(pushed))

  context.testScheduleEpochSnapshots()
  await tick()
  await tick()
  ok(pushed.length === 0, '同代次重复通知不推快照')

  statuses[0].generation = 2
  context.testScheduleEpochSnapshots()
  await tick()
  await tick()
  ok(pushed.length === 1 && pushed[0] === 'r1', '代次前进的实例补一帧完整快照', JSON.stringify(pushed))

  context.testScheduleEpochSnapshots()
  await tick()
  await tick()
  ok(pushed.length === 1, '代次未再前进时不重复推', JSON.stringify(pushed))

  statuses.length = 0
  statuses.push({ id: 'r3', generation: 1 })
  context.testScheduleEpochSnapshots()
  await tick()
  await tick()
  ok(pushed.length === 1, '被移除实例的登记被清理，新实例首次不误推', JSON.stringify(pushed))

  statuses[0].generation = 2
  context.testScheduleEpochSnapshots()
  context.testScheduleEpochSnapshots()
  await tick()
  await tick()
  ok(pushed.length === 2 && pushed[1] === 'r3', '同一轮多次通知合并为一次快照', JSON.stringify(pushed))

  switching.add('r3')
  statuses[0].generation = 3
  context.testScheduleEpochSnapshots()
  await tick()
  await tick()
  switching.clear()
  context.testScheduleEpochSnapshots()
  await tick()
  await tick()
  ok(pushed.length === 2, '切换中的实例不在这里补快照，切换结束后也不重复推', JSON.stringify(pushed))
}

await runSuite(import.meta.url, async (ok) => {
  await runEpochSnapshotTests(ok)
})
