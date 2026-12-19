import './lib/test-isolate.mjs'
import { strict as assert } from 'node:assert'
import { mkdtemp, mkdir, rename, rm, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ProjectMemory, MEMORY_IDLE_MS } = await compile('src/main/memory/project-memory.ts')
  const base = await mkdtemp(join(tmpdir(), 'project-memory-'))
  const sessions = join(base, 'sessions')
  await mkdir(sessions)
  let now = 10000000000
  const calls = []
  const reply = { title: '空闲摘要', text: '尚未验证', anchors: ['idle summary'] }
  const opts = { root: join(base, 'memory'), sessions, now: () => now, resolveProject: async cwd => cwd === 'unregistered' ? undefined : cwd === 'other' ? 'B' : 'A',
    summarize: async (model, prompt) => { calls.push({model,prompt}); return JSON.stringify(reply) } }
  const mem = new ProjectMemory(opts)
  const configure = (enabled, model = '') => mem.manage({ action: 'configure', enabled, model })
  const file = id => join(sessions, id + '.jsonl')
  const seed = async (id, cwd = 'project') => writeFile(file(id), JSON.stringify({ type:'session', id, cwd })+'\n')
  const entry = async (sid, id, parentId, rest) => appendFile(file(sid), JSON.stringify({id, parentId, ...rest})+'\n')
  const pair = async (sid, n, parentId, user = '讨论预压缩') => {
    await entry(sid, 'u'+n, parentId, {type:'message',message:{role:'user',content:user}})
    await entry(sid, 'a'+n, 'u'+n, {type:'message',message:{role:'assistant',content:[{type:'thinking',thinking:'HIDDEN'},{type:'text',text:'不再阻塞前台，待验证'}],stopReason:'stop'}})
  }
  const begin = (sid, before=null, cwd='project', current=()=>true) => mem.begin(cwd, sid, file(sid), before, current)
  const use = (scope, input) => mem.use(scope, input, 'a1')
  const act = { action:'write', title:'异步预压缩', text:'不阻塞前台', anchors:['shouldPrecompact','background summary'] }
  try {
    await seed('one'); await pair('one',1,null)
    ok(!await begin('one'),'默认关闭')
    await configure(true)
    const first = await begin('one')
    const saved = await use(first,act)
    await seed('two'); await pair('two',1,null)
    const second = await begin('two')
    for (const query of ['预压缩','shouldPrecompact','background summary','']) {
      ok((await use(second,{action:'search',query})).items[0].id===saved.id,`跨会话目录及中英文代码检索：${query}`)
    }
    const miss=await use(second,{action:'search',query:'TelescopeBattery'})
    ok(!miss.total && !miss.items.length && miss.directory[0].id===saved.id,'无关问题零匹配，单独给出目录供模型自行判断')
    await seed('other','other'); await pair('other',1,null)
    const remote = await begin('other',null,'other')
    ok((await use(remote,{action:'read',id:saved.id})).item.text===act.text,'不同项目直接读同一笔记')
    await seed('loose','unregistered')
    ok((await use(await begin('loose',null,'unregistered'),{action:'search',query:'预压缩'})).total===1,'不在项目列表中的会话共享同一目录')
    const where = await mem.manage({action:'inspect', ...saved})
    ok(where.items[0].sourceProjectId==='A' && where.items[0].sourceCwd==='project' && where.origin.entryId==='u1' && where.origin.excerpt==='讨论预压缩','笔记沿父链追溯至真实用户消息')
    const stale = await begin('one'); stale.current=()=>false
    await assert.rejects(use(stale,act),/scope/)
    await assert.rejects(use(second,{...act,text:'password: dummy-test'}),/sensitive/)
    ok(true,'跨项目共享、过期代次、敏感字段校验')
    const writes = await Promise.allSettled([1,2].map(n=>use(first,{...act,...saved,text:`更正 ${n}`})))
    ok(writes.filter(w=>w.status==='fulfilled').length===1,'并发更正只成功一次')
    await mem.manage({action:'edit',id:saved.id,version:2,text:'已固定',pinned:true})
    await assert.rejects(use(first,{action:'forget',id:saved.id,version:3}),/Protected/)
    const updated = {action:'edit',id:saved.id,version:3,title:'指定编译流程',text:'只运行增量测试',anchors:['QuickBuild','局部测试'],pinned:true}
    await assert.rejects(mem.manage({...updated,anchors:['access_token=fixture-only']}),/sensitive/)
    await assert.rejects(mem.manage({...updated,title:' '}),/sensitive/)
    const otherNote = await use(second,{...act,title:'另一个主题'})
    await assert.rejects(mem.manage({...updated,title:'另一个主题'}),/Topic exists/)
    await mem.manage(updated)
    await assert.rejects(mem.manage(updated),/changed/)
    const revised = (await use(second,{action:'search',query:'QuickBuild'})).items[0]
    ok(revised.id===saved.id && revised.title===updated.title && revised.version===4 && revised.pinned,'管理页编辑标题、正文与关键词，保留锁定并防止旧版本覆盖')
    await mem.manage({action:'forget',...otherNote})
    const current = await begin('two')
    await rename(file('one'),file('trash'))
    await assert.rejects(mem.manage({...updated,version:4}),/unavailable/)
    ok(!(await use(current,{action:'search'})).total,'进入回收站后立即不可见')
    await rename(file('trash'),file('one'))
    ok((await use(current,{action:'read',id:saved.id})).item.pinned,'恢复后可查，锁定项不可被模型删除')
    await mem.manage({action:'forget',id:saved.id,version:4})
    await assert.rejects(use(first,act),/scope/)
    await configure(true,'fixture/small')
    const scope = await begin('one')
    await mem.settled(scope,'a1')
    now += MEMORY_IDLE_MS - 1; await mem.tick()
    ok(!calls.length && MEMORY_IDLE_MS===3000000,'50 分钟内不触发')
    await pair('one',2,'a1','后续纠正')
    await mem.settled(await begin('one','a1'),'a2')
    now+=2; await mem.tick()
    ok(!calls.length,'新对话重置计时')
    const restarted = new ProjectMemory(opts)
    now+=MEMORY_IDLE_MS
    await Promise.all([restarted.tick(),restarted.tick()]); await restarted.tick()
    ok(calls.length===1 && calls[0].prompt.includes('后续纠正') && !calls[0].prompt.includes('HIDDEN'),'重启恢复，并发仅执行一次，排除思考')
    await pair('one',3,'a2','Only-new 不要清空目录')
    await mem.settled(await begin('one','a2'),'a3'); now+=MEMORY_IDLE_MS; await mem.tick()
    ok(calls.length===2 && !calls[1].prompt.includes('后续纠正') && calls[1].prompt.includes('Only-new'),'空闲仅提取新增加的内容')
    const episode=(await mem.manage()).items.find(i=>i.entryId==='a3')
    const proof=await use(await begin('other',null,'other'),{action:'read',id:episode.id})
    ok(proof.historicalUserStatements?.[0].quote==='Only-new 不要清空目录','按条目与指纹回查用户约束，保留否定词')
    const inspect = {action:'inspect',id:episode.id,version:episode.version}
    ok((await mem.manage(inspect)).statements[0]===proof.historicalUserStatements[0].quote,'设置页可按需核对模型召回时看到的原话')
    ok((await mem.manage(inspect)).origin.entryId === 'u3','增量摘要定位本次总结的首轮原文')
    const correction = {action:'edit',id:episode.id,version:episode.version,title:'修正后的摘要',text:'用户纠正的内容',anchors:['corrected'],pinned:false}
    await assert.rejects(mem.manage({...correction,pinned:true}),/Invalid/)
    await mem.manage(correction)
    await assert.rejects(mem.manage(inspect),/changed/)
    const corrected=await use(await begin('two'),{action:'read',id:episode.id})
    ok(corrected.item.text===correction.text && corrected.item.kind==='episode' && !corrected.historicalUserStatements,'用户修订后保留摘要类型，召回不再附加已更正的旧原话')
    await seed('branch'); await pair('branch',1,null,'私密旧分支')
    await pair('branch',2,'a1','已获准的新片段')
    await entry('branch','c','a2',{type:'compaction',summary:'私密旧分支',firstKeptEntryId:'u2'})
    await mem.settled(await begin('branch','a1'),'c','c'); await mem.tick()
    ok(!(await mem.manage()).items.some(i=>i.kind==='checkpoint'),'不复用含未授权前缀的滚动摘要')
    now+=MEMORY_IDLE_MS; await mem.tick()
    ok(!calls.at(-1).prompt.includes('私密旧分支') && calls.at(-1).prompt.includes('已获准的新片段'),'克隆的历史不参与新任务')
    await seed('clean'); await pair('clean',1,null); await pair('clean',2,'a1','独立尾段')
    await entry('clean','c','a2',{type:'compaction',summary:'已验证旧版本的方案摘要\n<current-files>NOT_FOR_MEMORY</current-files>',firstKeptEntryId:'u2'})
    await mem.settled(await begin('clean'),'c','c'); await mem.tick()
    const checkpoints = async ()=>(await mem.manage()).items.filter(i=>i.kind==='checkpoint')
    ok((await checkpoints())[0].text==='已验证旧版本的方案摘要' && calls.length===3,'正式摘要立即复用且不含源码附录')
    const checkpoint = (await checkpoints())[0]
    const crossCheck=await use(await begin('other',null,'other'),{action:'read',id:checkpoint.id})
    ok(crossCheck.item.kind==='checkpoint' && (await mem.manage({action:'inspect',id:checkpoint.id,version:1})).origin.entryId==='u1','跨项目复用正式摘要，定位已压缩原文而不是保留的尾段')
    const editCheckpoint = {action:'edit',id:checkpoint.id,version:1,text:'更正'.repeat(1800),pinned:false}
    await assert.rejects(mem.manage({...editCheckpoint,text:'长'.repeat(6001)}),/sensitive/)
    await mem.manage(editCheckpoint)
    ok((await checkpoints())[0].text===editCheckpoint.text,'压缩副本可编辑，不受短笔记长度限制')
    now+=MEMORY_IDLE_MS; await mem.tick()
    ok(calls.length===4 && calls[3].prompt.includes('独立尾段') && !calls[3].prompt.includes('讨论预压缩'),'长会话只调用一次尾段总结')
    await pair('clean',3,'c','最新活动')
    await entry('clean','c2','a3',{type:'compaction',summary:'最新一份检查点',firstKeptEntryId:'u3'})
    await mem.settled(await begin('clean','c'),'c2','c2'); await mem.tick()
    ok((await checkpoints()).length===1 && (await checkpoints())[0].entryId==='c2','同一分支只保留最新检查点')
    await mem.rewind('clean')
    ok(!(await checkpoints()).length,'回退移除已离开分支的检查点')
    await seed('race'); await pair('race',1,null)
    await mem.settled(await begin('race'),'a1'); now+=MEMORY_IDLE_MS
    const slow = new ProjectMemory({...opts,summarize:async()=>{await configure(false);return JSON.stringify(reply)}})
    await slow.tick()
    ok(!(await mem.manage()).items.some(i=>i.sessionId==='race'),'中途关闭，晚到的结果无法提交')
    await assert.rejects(new ProjectMemory({...opts,readonly:true}).manage({action:'configure',enabled:true,model:''}),/Read-only/)
    await mem.removeSource('one')
    ok(!(await mem.manage()).items.some(i=>i.sessionId==='one'),'清理来源联动删除，恢复只读模式拒绝写入')
    await configure(true,'fixture/small')
    now+=86400000
    await seed('sensitive'); await pair('sensitive',1,null,'access_token=synthetic-only')
    await mem.settled(await begin('sensitive'),'a1'); now+=MEMORY_IDLE_MS; await mem.tick()
    ok((await mem.manage()).callsToday===0,'敏感字段和孤立回答不进入额外推理')
    const fail = new ProjectMemory({...opts,summarize:async()=>'{not valid}'})
    await seed('broken'); await pair('broken',1,null)
    await mem.settled(await begin('broken'),'a1'); now+=MEMORY_IDLE_MS; await fail.tick(); await fail.tick()
    ok((await mem.manage()).callsToday===1,'格式错误退避，不立即重试')
    now+=600001; await fail.tick(); now+=600001; await fail.tick()
    ok((await mem.manage()).failed===1 && (await mem.manage()).callsToday===2,'连续失败后暂停任务')
    for(let n=0;n<11;n++){
      const sid='budget'+n
      await seed(sid); await pair(sid,1,null); await mem.settled(await begin(sid),'a1')
    }
    now+=MEMORY_IDLE_MS; await mem.tick(true)
    ok((await mem.manage()).callsToday===2,'接收摘要事件时不挤占前台模型请求')
    for(let n=0;n<11;n++) await mem.tick()
    ok((await mem.manage()).callsToday===12 && (await mem.manage()).pending===1,'含失败调用在内，全局每日 12 次硬上限')
    now+=86400000; await mem.tick()
    ok((await mem.manage()).callsToday===1 && (await mem.manage()).pending===0,'新日期自动恢复剩余任务')
    await seed('oversized')
    await entry('oversized','u1',null,{type:'message',message:{role:'user',content:'原始前提'+'甲'.repeat(3000)}})
    for(let n=1;n<=9;n++){
      await entry('oversized','a'+n,n===1?'u1':'a'+(n-1),{type:'message',message:{role:'assistant',content:`答复-${n}:`+'乙'.repeat(3000)}})
    }
    await pair('oversized',10,'a9','下一回合'+'丙'.repeat(3000))
    await mem.settled(await begin('oversized'),'a10'); now+=MEMORY_IDLE_MS; await mem.tick()
    const excerpt = () => JSON.parse(calls.at(-1).prompt.split('\n').at(-1))
    ok(excerpt().length<=24000 && excerpt().startsWith('user: 原始前提') && excerpt().includes('答复-9:') && !excerpt().includes('下一回合'),'单个超长回合限制输入并保留用户前提和最终回答')
    now+=MEMORY_IDLE_MS; await mem.tick()
    ok(excerpt().startsWith('user: 下一回合') && !excerpt().includes('答复-9:') && !(await mem.manage()).pending,'超出预算的后续回合独立总结，不跳过也不重复')
  } finally { await rm(base,{recursive:true,force:true}) }
})
