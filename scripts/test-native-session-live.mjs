import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { mkdtemp, mkdir, open, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { importTestBundle } from './lib/test-bundle.mjs'
import { selectedPiRuntime } from './lib/pi-runtime-location.mjs'

const piBin = join(selectedPiRuntime(resolve('resources/pi-runtime')), 'dist/bundle/cli.js')
if (!statSync(piBin, { throwIfNoEntry: false })?.isFile()) {
  throw new Error(`原生会话测试缺少随包 pi：${piBin}。请先为当前工作树提供匹配的 resources/pi-runtime；不能用全局 pi 代替，后者可能不支持 navigate_tree。`)
}
const root = await mkdtemp(join(tmpdir(), 'inkstone-native-live-'))
await mkdir('out/test', { recursive: true })
const compiledDir = await mkdtemp(resolve('out/test/.inkstone-native-live-'))
const before = { ...process.env }
let agent, checks = 0
const check = (value, message) => { assert.ok(value, message); checks++ }
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++ }
try {
  const pi = join(root, 'pi'), data = join(root, 'data'), sessions = join(root, 'sessions')
  const projectConfig = join(root, '.pi', 'settings.json')
  const packages = [join(root, 'hooks'), join(root, 'disabled-hooks')]
  for (const path of [pi, data, sessions, join(root, '.git'), join(root, '.pi'), ...packages]) await mkdir(path)
  for (const path of packages) {
    await writeFile(join(path, 'package.json'), JSON.stringify({ name: path.split(/[\\/]/).at(-1), version: '1.0.0', pi: { extensions: ['hooks.mjs'] } }))
    await writeFile(join(path, 'hooks.mjs'), "export default pi => pi.on('session_start', () => {})")
  }
  await writeFile(projectConfig, JSON.stringify({ packages: [packages[0], { source: packages[1], extensions: [] }] }))
  Object.assign(process.env, { YAN_PI_DIR: pi, PI_CODING_AGENT_DIR: pi, YAN_DATA_DIR: data, YAN_SESSIONS_DIR: sessions, HOME: root, USERPROFILE: root, PI_OFFLINE: '1' })
  for (const key of Object.keys(process.env)) if (/API_KEY$|AUTH_TOKEN$|ACCESS_TOKEN$|^ANTHROPIC_|^CLAUDE_CODE_OAUTH_TOKEN$/.test(key)) delete process.env[key]
  await writeFile(join(pi, 'settings.json'), JSON.stringify({ packages: [], defaultProvider: 'fixture', defaultModel: 'one', compaction: { enabled: false } }))
  await writeFile(join(pi, 'auth.json'), '{}')
  await writeFile(join(pi, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'local-never-used',
    models: ['one','two'].map(id => ({ id, name: id, reasoning: false, input: ['text'], cost: { input:0,output:0,cacheRead:0,cacheWrite:0 }, contextWindow:32000,maxTokens:2048 }))
  } } }))
  const outfile = join(compiledDir, 'agent.mjs')
  await build({ entryPoints:['src/main/agent.ts'], outfile, bundle:true, packages:'external', platform:'node', format:'esm', logLevel:'silent', plugins:[{ name:'unused-electron', setup(b) {
    b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'fixture'}))
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export const app={getLocale:()=> 'zh-CN',getPath:()=> ${JSON.stringify(root)}};export class BrowserWindow{};export const session={};export const net={fetch:globalThis.fetch};export const shell={openExternal:async()=>{}};export const safeStorage={isEncryptionAvailable:()=>false};`,loader:'js'}))
  }}] })
  const { AgentController } = await import(pathToFileURL(outfile).href)
  const { exportSessionJsonl, importSessionJsonl } = await importTestBundle({ entryPoints: ['src/main/native-session-io.ts'] })
  const create = (persistBranch = false) => {
    const controller = new AgentController({ cwd:root, piBin, push:()=>{},
      ...(persistBranch ? { branchSelectionExtension: resolve('resources/pi-extensions/branch-selection.js') } : {}) })
    controller.maybeGenerateTitle = async () => null
    return controller
  }
  agent = create()
  check((await agent.start()).ok, 'real bundled pi starts with thin bridge')
  check(!(await agent.runtimePackagePaths()).includes(join(packages[0], 'hooks.mjs')), 'untrusted project hook package is not active')
  const timestamp = new Date().toISOString()
  const user = text => ({ role:'user',content:[{type:'text',text}],timestamp:Date.now() })
  const assistant = text => ({ role:'assistant',content:[{type:'text',text}],api:'openai-completions',provider:'fixture',model:'one',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop',timestamp:Date.now() })
  const header = {type:'session',version:3,id:'native-fixture-session',timestamp,cwd:root}
  const records = [header,...[
    ['u1',null,user('ROOT')], ['a1','u1',assistant('ROOT-ANSWER')],
    ['u2','a1',user('ABANDONED')], ['a2','u2',assistant('ABANDONED-ANSWER')],
    ['u3','a1',user('TAIL-BRANCH')]
  ].map(([id,parentId,message])=>({type:'message',id,parentId,timestamp,message}))]
  const file = join(sessions,'seed.jsonl')
  await writeFile(file,records.map(x=>JSON.stringify(x)).join('\n')+'\n')
  check((await agent.switchSession(file)).ok,'fixture session loads without any model request')
  const tree = await agent.sessionTree()
  const initialSnapshot = await agent.sessionEntries()
  const initialLeaf = initialSnapshot.entries.find(entry => entry.id === tree.leafId)
  check(tree.leafId === 'u3' || initialLeaf?.parentId === 'u3', 'native leaf includes pi metadata appended during restore')
  check((tree.tree ?? []).length>0,'get_tree returns real nodes')
  const rpc = agent.rpc
  const send = rpc.command.bind(rpc)
  const entryViews = []
  rpc.command = (type, payload, opts) => {
    if (type === 'get_entries') entryViews.push(payload?.view)
    return send(type, payload, opts)
  }
  const navigated = await agent.nativeNavigate('a1')
  rpc.command = send
  check(navigated.ok && !navigated.cancelled,'native navigation succeeds without a summary call')
  equal(entryViews, ['leaf'], 'branch navigation reads only the native leaf over RPC')
  equal((await agent.sessionTree()).leafId,'a1','real native leaf changed in memory')
  equal((await agent.getMessages()).filter(m=>m.role==='user').map(m=>m.text),['ROOT'],'desktop chat projects only selected branch')
  const delta = await agent.sessionEntries('u2')
  equal(delta.entries.filter(e=>e.type === 'message').map(e=>e.id),['a2','u3'],'get_entries cursor preserves append order')
  const exported = await exportSessionJsonl({sourcePath:file,outputPath:join(root,'branch.jsonl'),leafId:'a1'})
  check(exported.ok,'live-leaf JSONL export succeeds')
  const exportedText = await readFile(join(root,'branch.jsonl'),'utf8')
  check(!exportedText.includes('ABANDONED')&&!exportedText.includes('TAIL-BRANCH'),'JSONL excludes other branches')
  const imported = await importSessionJsonl({sourcePath:file,sessionDir:sessions,freshSessionId:true})
  check(imported.ok && imported.sessionId !== header.id,'imported copy receives unique desktop identity')
  equal(JSON.parse((await readFile(imported.destinationPath,'utf8')).split('\n')[0]).id,imported.sessionId,'fresh identity persists in copied header')
  await agent.nativeReload()
  check((await agent.nativeScopedModels()).scopedModels.length===0,'native reload completes and fresh bridge still answers')
  await agent.nativeSetScopedModels(['fixture/two'])
  equal(JSON.parse(await readFile(join(pi,'settings.json'),'utf8')).enabledModels,['fixture/two'],'native model scope persisted')
  await agent.nativeSetProjectTrust(true)
  check(Object.values(JSON.parse(await readFile(join(pi,'trust.json'),'utf8'))).includes(true),'canonical trust decision persisted')
  const blocked = await agent.send('/__inkstone_native bad')
  check(!blocked.ok,'internal command rejected by ordinary prompt entry')
  await agent.stop()
  agent = create()
  check((await agent.start()).ok,'new isolated runtime applies saved native settings')
  equal((await agent.nativeScopedModels()).scopedModels.map(m=>m.key),['fixture/two'],'scope becomes effective after runtime recreation')
  check((await agent.nativeProjectTrust()).effectiveTrusted,'new runtime recognizes saved trust')
  const paths = await agent.runtimePackagePaths()
  check(paths.includes(join(packages[0], 'hooks.mjs')), `loaded hooks-only package appears in runtime resources: ${JSON.stringify(paths)}`)
  check(!paths.includes(join(packages[1], 'hooks.mjs')), 'filtered-out extension is not active')
  const added = join(pi, 'extensions', 'added-hook.js')
  await mkdir(join(pi, 'extensions'))
  await writeFile(added, "export default pi => pi.on('session_start', () => {})")
  await agent.nativeReload()
  const reloadedPaths = await agent.runtimePackagePaths()
  check(reloadedPaths.includes(added), `runtime resource check sees the added hook after reload: ${JSON.stringify(reloadedPaths)}`)
  const broken = join(pi, 'extensions', 'broken-hook.js')
  await writeFile(broken, 'export default () => { throw new Error("fixture factory failed") }')
  await agent.nativeReload()
  check(!(await agent.runtimePackagePaths()).includes(broken), 'extension whose factory threw is not active')
  await agent.stop()
  agent = create(true)
  check((await agent.start()).ok && (await agent.switchSession(file)).ok, 'load fixture with branch persistence enabled')
  check(agent.extensionSkip()?.extensions.some(item => item.name === 'broken-hook.js'), 'restart skipped the broken hook, not the branch persistence extension')
  for (const [target, expected, visible] of [['u2', 'a1', ['ROOT']], ['a2', 'a2', ['ROOT', 'ABANDONED']], ['u1', null, []]]) {
    const moved = await agent.nativeNavigate(target)
    check(moved.ok && !moved.cancelled, 'navigate to ' + target)
    equal(moved.leafId, expected, 'logical navigation receipt excludes the storage marker')
    await agent.stop()
    agent = create(true)
    check((await agent.start()).ok && (await agent.switchSession(file)).ok, 'reopen without appending a message')
    equal((await agent.getMessages()).filter(m=>m.role==='user').map(m=>m.text), visible, 'reopening keeps the selected branch')
    const snapshot = await agent.sessionEntries()
    const branchMarker = snapshot.entries.findLast(entry=>entry.customType==='inkstone.branch-selection')
    equal(branchMarker?.parentId, expected, 'pi persisted the selected parent, including a root rewind')
  }
  const now = Date.now()
  const external = await agent.nativeRuntime.appendAntigravityTurn({
    sessionId: header.id, user: 'EXTERNAL', model: 'fixture', status: 'stop', startedAt: now, endedAt: now + 2,
    steps: [{ text: 'STEP' }, { text: 'ANSWER' }]
  })
  const saved = await agent.sessionEntries()
  equal(saved.entries.at(-1)?.id, external.assistantId, 'external turn keeps its exact resume head with branch persistence enabled')
  equal(external.assistantIds.length, 2, 'both assistant steps are acknowledged')
  const compact = await agent.nativeRuntime.appendAntigravityCompaction({
    sessionId: header.id, summary: 'EXTERNAL SUMMARY', tokensBefore: 200, firstKeptEntryId: external.userId
  })
  await agent.stop()
  agent = create(true)
  check((await agent.start()).ok && (await agent.switchSession(file)).ok, 'reopen after external compaction')
  const reopened = await agent.sessionEntries()
  equal(reopened.entries.at(-1)?.id, compact.entryId, 'external compaction remains the persisted leaf without a marker')
  equal(reopened.entries.filter(entry => entry.id === external.assistantId).length, 1, 'external answer is saved exactly once')
  const sessionRpc = agent.rpc
  const command = sessionRpc.command.bind(sessionRpc)
  sessionRpc.command = (type, ...args) => type === 'get_state' ? Promise.resolve({ success: false }) : command(type, ...args)
  const unconfirmed = await agent.nativeNavigate('a2').then(() => false, () => true)
  sessionRpc.command = command
  check(unconfirmed, 'a navigation whose session cannot be confirmed is not reported as successful')
  if (process.argv.includes('--large-branch')) {
    const large = join(sessions, 'large-branch.jsonl')
    const fh = await open(large, 'wx')
    const write = (entry) => fh.write(JSON.stringify(entry) + '\n')
    try {
      await write({ ...header, id: 'native-large-fixture' })
      await write(records[1])
      await write(records[2])
      const state = 'x'.repeat(1024 * 1024)
      for (let i = 0; i < 70; i++) {
        await write({ type: 'custom', customType: 'codemode-store', data: { state }, id: `big-${i}`, parentId: i ? `big-${i - 1}` : 'a1', timestamp })
      }
      await write({ type: 'message', id: 'big-side-user', parentId: 'big-69', timestamp, message: user('OLD-SIDE') })
      await write({ type: 'message', id: 'big-main-user', parentId: 'a1', timestamp, message: user('NEW-SIDE') })
    } finally { await fh.close() }
    const bytes = (await stat(large)).size
    check(bytes > 64 * 1024 * 1024, 'large fixture exceeds the host maximum RPC line length')
    check((await agent.switchSession(large)).ok, 'large branched session opens without a model request')
    const activeRpc = agent.rpc
    const send = activeRpc.command.bind(activeRpc)
    activeRpc.command = (type, payload, opts) => {
      if (type === 'get_entries' && payload?.view !== 'leaf') throw new Error('large branch must not request full history')
      return send(type, payload, opts)
    }
    const t = performance.now()
    const navigation = await agent.nativeNavigate('a1')
    activeRpc.command = send
    check(navigation.ok && !navigation.cancelled, 'large branch navigates with the leaf-only RPC')
    equal((await agent.getMessages()).filter(m => m.role === 'user').map(m => m.text), ['ROOT'], 'large session shows only the chosen branch')
    console.log(`large branch: ${bytes} bytes, navigation ${Math.round(performance.now() - t)} ms`)
  }
  console.log(`native-session-live: ${checks} checks passed (real pi, no model/network)`)
} catch (error) {
  if (error instanceof Error && error.message.includes('Unknown command: navigate_tree')) {
    throw new Error(`当前 pi 运行时不支持 navigate_tree：${piBin}。请核对 resources/pi-runtime/current.json，使用与本提交匹配的砚随包 pi。`, { cause: error })
  }
  throw error
} finally {
  await agent?.stop().catch(()=>{})
  for(const key of Object.keys(process.env)) if(!(key in before)) delete process.env[key]
  Object.assign(process.env,before)
  await rm(compiledDir,{recursive:true,force:true})
  await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}).catch(error=>console.warn('fixture cleanup:',error.message))
}
