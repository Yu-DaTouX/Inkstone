// 便携版：打开、聊一句、数据落在旁边的夹子、第二次打开、退出后不留东西
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { startFakeModel } from '../debug/lib/fake-model.mjs'
import * as L from './lib.mjs'
const { check, note, log, sleep } = L
const V = process.env.LAB_B; const portable = join(process.env.LAB_PKG, V, `Inkstone-${V}-win-2-portable.exe`)
const fake = await startFakeModel(); const home = process.env.LAB_DIR || 'D:\\portable'
mkdirSync(home, { recursive: true }); const exe = join(home, 'Inkstone-portable.exe'); copyFileSync(portable, exe)
const data = join(home, 'inkstone-data'); const pass = process.env.LAB_PASS; const open = async (label, unlock) => { try { return await L.startApp(exe, { unlock }) } catch (e) { check(false, label, String(e)); L.dump(label, home); note('便携版日志', L.appLogs(join(data, 'logs')).slice(-4000)); note('数据夹', existsSync(data) ? readdirSync(data) : '没有'); note('全部进程', L.processes((p) => p.Name === L.EXE).map((p) => p.CommandLine)); L.finish() } }
const bye = async (app) => { await app.ui.ev('void window.yan.win.requestExit(); true').catch(() => {}); return L.waitFor('便携版退出', () => app.exit, 60_000) }
const first = await open('便携版第一次打开', pass || 'skip')
check(first.composer && first.ready, '便携版能打开，pi 就绪', { page: first.pageMs, composer: first.composerMs, ready: first.readyMs })
await first.ui.shot('便携版'); const st = await L.status(first); check(st.portable === true && st.automatic === false, '便携版不走自动更新', st)
note('pi', await first.ui.ev('window.yan.piInfo()')); await L.skipGuide(first); await sleep(12_000)
check((await bye(first))?.code === 0, '便携版正常退出', first.exit); note('旁边的文件', readdirSync(home)); note('数据夹', readdirSync(data))
check(!existsSync(L.USER_DATA) && !existsSync(L.INK), '没在系统用户目录留东西', [L.USER_DATA, L.INK].filter(existsSync).map((d) => [d, readdirSync(d)]))
const pi = join(data, 'pi-agent'); mkdirSync(pi, { recursive: true })
writeFileSync(join(pi, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: `http://127.0.0.1:${fake.port}/v1`, api: 'openai-responses', apiKey: 'fake-key', models: [{ id: 'fake-model', name: 'Fake', reasoning: false, input: ['text'], contextWindow: 400000, maxTokens: 32000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }))
writeFileSync(join(pi, 'settings.json'), JSON.stringify({ defaultProvider: 'fake', defaultModel: 'fake-model' }))
const again = await open('便携版第二次打开', pass); check(again.ready, '便携版第二次打开', { page: again.pageMs, composer: again.composerMs, ready: again.readyMs })
await L.chat(again, '便携版里说一句'); const sessions = () => [...L.fileList(data).values()].filter((p) => p.endsWith('.jsonl') && /sessions/.test(p))
check(await L.waitFor('回复', () => sessions().some((f) => /"role":"assistant"/.test(readFileSync(f, 'utf8'))), 60_000), '便携版能聊，会话存在旁边', sessions()); await again.ui.shot('便携版聊过'); await bye(again); await sleep(2500)
note('临时目录残留', readdirSync(process.env.TEMP).filter((n) => /^ns.*tmp$|yan|砚|^[0-9A-Za-z]{27}$/i.test(n))); check(!L.processes((p) => p.Name === L.EXE).length, '退出后没有残留进程')
L.finish()
