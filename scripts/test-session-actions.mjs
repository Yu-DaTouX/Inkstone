import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import vm from 'node:vm'
import ts from 'typescript'

const child = spawnSync(process.execPath, ['scripts/test-v3-composer-ownership.mjs', '--session-actions-only'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
process.stdout.write(child.stdout ?? '')
process.stderr.write(child.stderr ?? '')
assert.equal(child.error, undefined)
assert.equal(child.status, 0)
assert.match(child.stdout, /结果：[1-9]\d* 通过 \/ 0 失败/)

function find(tree, predicate) {
  let found
  const visit = node => { if (!found && predicate(node)) found = node; ts.forEachChild(node, visit) }
  visit(tree)
  assert.ok(found)
  return found
}
const file = 'src/main/agent.ts'
const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
const method = find(tree, node => ts.isMethodDeclaration(node) && node.name.getText(tree) === 'enqueueCapabilityChange')
const compiled = ts.transpileModule(`class Fixture { ${method.getText(tree)} }\nglobalThis.Fixture = Fixture`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const context = vm.createContext({ pick: zh => zh })
vm.runInContext(compiled, context)
for (const field of ['session', 'rpc', 'generation']) {
  const agent = new context.Fixture()
  agent.rpc = {}
  agent.state = { sessionId: 'A' }
  agent.capabilityOpts = { runnerGeneration: 5 }
  let release
  agent.capabilityChangeTail = new Promise(resolve => { release = resolve })
  let writes = 0
  const result = agent.enqueueCapabilityChange(async () => { writes++; return { ok: true } })
  if (field === 'session') agent.state = { sessionId: 'B' }
  if (field === 'rpc') agent.rpc = {}
  if (field === 'generation') agent.capabilityOpts = { runnerGeneration: 6 }
  release()
  assert.equal((await result).ok, false)
  assert.equal(writes, 0)
}
const ready = new context.Fixture()
ready.rpc = {}
ready.state = { sessionId: 'A' }
ready.capabilityOpts = { runnerGeneration: 5 }
ready.capabilityChangeTail = Promise.resolve()
assert.equal((await ready.enqueueCapabilityChange(async () => ({ ok: true }))).ok, true)

const turnFile = 'src/renderer/src/features/session/TurnView.tsx'
const turn = ts.createSourceFile(turnFile, readFileSync(turnFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const button = find(turn, node => ts.isJsxOpeningElement(node) && node.attributes.properties.some(prop => ts.isJsxAttribute(prop) && prop.name.getText(turn) === 'data-testid' && prop.initializer?.text === 'v3-msg-rewind'))
const handler = button.attributes.properties.find(prop => ts.isJsxAttribute(prop) && prop.name.getText(turn) === 'onPress').initializer.expression
const openHere = find(turn, node => ts.isVariableDeclaration(node) && node.name.getText(turn) === 'openHere')
const source = ts.transpileModule(`const ${openHere.getText(turn)}\nglobalThis.click = ${handler.getText(turn)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const opened = []
let activated = 'owner'
const rewindContext = vm.createContext({ openRewind: target => opened.push(target.recordId ? `${target.entryId}:${target.recordId}` : target.entryId), checkpointId: null, rewindOwner: 'owner', displayText: '继续', msg: { entryId: 'first', text: '继续' },
  setOpening() {}, activateForRewind: async () => activated, useStore: { getState: () => ({ checkpoints: ['saved'] }) }, ownedCheckpointId: (records, _msg, owner) => owner === 'owner' ? records[0] : null })
vm.runInContext(source, rewindContext)
rewindContext.click()
rewindContext.msg = { entryId: 'second', text: '继续' }
rewindContext.click()
assert.deepEqual(opened, ['first', 'second'])
rewindContext.rewindOwner = null
rewindContext.click()
await new Promise(setImmediate)
assert.equal(opened.at(-1), 'second:saved', '会话没激活时先激活，再带上刚读到的存档打开')
activated = null
rewindContext.click()
await new Promise(setImmediate)
assert.equal(opened.length, 3, '激活失败或中途切走就不打开')
console.log('PASS session actions: renderer target races, queued session/RPC/generation guards, duplicate-text rewind entry IDs')
