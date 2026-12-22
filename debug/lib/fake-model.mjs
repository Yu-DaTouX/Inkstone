import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sleep } from './env.mjs'
import { galleryMarkdown } from './visual-gallery.mjs'

function lastUserText(input) {
  for (let i = input.length - 1; i >= 0; i--) {
    const item = input[i]
    if (item.role !== 'user') continue
    const content = item.content
    return typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('')
  }
  return ''
}

export function usageFromText(text) {
  const head = /^\s*USAGEIN=(\d+)/.exec(text ?? '')
  if (!head) return { input: 100, output: 50 }
  const out = Number(/USAGEOUT=(\d+)/.exec(text)?.[1])
  return {
    input: Math.min(Math.round(Number(head[1])), 2_000_000),
    output: Number.isFinite(out) ? Math.min(Math.round(out), 200_000) : 50
  }
}

function toolOutputsSinceUser(input) {
  let count = 0
  for (let i = input.length - 1; i >= 0; i--) {
    if (input[i].role === 'user') break
    if (input[i].type === 'function_call_output') count++
  }
  return count
}

export function longText() {
  const parts = ['# 长文本流式测试\n\n这是一段用来检验流式渲染的长回复。\n\n']
  for (let i = 1; i <= 120; i++) parts.push(`- 列表第 ${i} 项：砚把模型输出逐字显示在界面上，这一行用来撑长末尾块。\n\n  补充说明 ${i}，缩进续行。\n`)
  parts.push('\n```ts\n')
  for (let i = 1; i <= 120; i++) parts.push(`const value${i} = compute(${i}, 'segment-${i}')\n`)
  parts.push('```\n\n| 列 A | 列 B | 列 C |\n| --- | --- | --- |\n')
  for (let i = 1; i <= 60; i++) parts.push(`| a${i} | b${i} | c${i} |\n`)
  parts.push('\n结束。\n')
  return parts.join('')
}

function mdShow() {
  const image = 'fig/pic.png'
  const code = Array.from({ length: 26 }, (_, i) => `const item${i} = await load('segment-${i}', { retry: ${i % 3}, label: "第 ${i} 项" }) // 注释 ${i}`).join('\n')
  const rows = Array.from({ length: 14 }, (_, i) => `| ${'x'.repeat(1 + (i * 7) % 11)}${i} | ${i % 4 === 3 ? '较长的一格内容用来撑宽这一列，看列宽会不会跳' : '值 ' + i} | ${i * 17 % 100}% |`).join('\n')
  return [
    '## 流式渲染检查\n\n',
    '先看行内：调用 `loadSegment(index)` 会返回 **加粗强调** 的结果，详见[官方文档页面](https://example.com/docs/streaming/guide)，路径 `src/main/index.ts` 也在里面，再来一句收尾的话。\n\n',
    '### 代码\n\n```ts\n' + code + '\n```\n\n',
    '### 表格\n\n| 名称 | 说明 | 占比 |\n| --- | --- | --- |\n' + rows + '\n\n',
    '### 公式\n\n行内公式 $E = mc^2$ 与 $a_i + b_i$ 夹在句子里，块公式如下：\n\n$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n\n',
    '### 图\n\n```mermaid\nflowchart LR\n  A[开始] --> B{判断}\n  B -->|是| C[处理]\n  B -->|否| D[结束]\n  C --> D\n```\n\n',
    '### 图片\n\n![示例图](' + image + ')\n\n',
    '- 列表项一：普通文字\n- 列表项二：含 `代码` 与 [链接](https://example.com/x)\n- 列表项三：收尾\n\n',
    '全部内容到此结束。\n'
  ].join('')
}

function mdCode() {
  const lines = Array.from({ length: 220 }, (_, i) => `export function handler${i}(input: Record<string, unknown>, options = { retry: ${i % 4}, label: "第 ${i} 个" }): string { return JSON.stringify({ input, options, index: ${i} }) }`)
  return ['下面是完整实现：\n\n', '```ts\n' + lines.join('\n') + '\n```\n\n', '以上就是全部代码。\n'].join('')
}

function mdReal() {
  return [
    '## 修复结果\n\n',
    '问题出在 `src/main/agent.ts` 的**重试逻辑**：失败后没有清掉旧的订阅，导致同一事件被处理了两次。详见[排查记录](https://example.com/notes/retry)。\n\n',
    '### 改动\n\n',
    '1. **清理订阅**：重试前先调用 `unsubscribe()`，再重新挂上。\n',
    '2. **去重事件**：用 `eventId` 做幂等，重复的直接丢弃。\n',
    '   - 覆盖断线重连\n   - 覆盖超时重试\n',
    '3. ~~旧的计时器~~ 已移除。\n\n',
    '| 文件 | 改动 | 行数 |\n| --- | --- | --- |\n| agent.ts | 清理订阅 | +12 -3 |\n| events.ts | 事件去重 | +20 -0 |\n| retry.test.ts | 新增用例 | +48 -0 |\n\n',
    '> 注意：旧会话里已有的重复事件不会被回填，只影响新事件。\n\n',
    '运行测试：\n\n```bash\nnpm run test -- retry\n```\n\n',
    '---\n\n',
    '**结论**：已修复，测试通过。如需我顺带清理日志，请告诉我。\n'
  ].join('')
}

const SUGGESTION_MARKER ="[Inkstone: predict the user's next message]"

function reportDemo() {
  return [
    '6 份提示词清单都回来了。汇报难读的根子是最终回复的规则散在 5 处、互相打架。*主会话每次固定带约 1.5 万字符，其中一处明确要求「只写散文、不用列表」。*',
    '',
    '*原本打算直接改提示词，你说先不急，已经撤回，草稿存在 `.tmp/prompt-refactor/`。*',
    '',
    '草案已写好，分三期做。**要你定：子代理带不带 AGENTS.md。***这关系到并行派子代理时的成本。*',
    '',
    '真实模型会不会遵守新格式还没测。*要花额度，跑之前会先问你。*'
  ].join('\n')
}

export const SECRET_TEST_MARKER = 'Sup3r-Secret-9x-TESTONLY'
let secretMarkerSeen = false

export const FAKE_TRIGGERS = {
  MDCODE: '一段 220 行（约 38KB）的 ts 代码块加前后各一句话，不规则块长与间隔，用来看长代码块流式渲染',
  MDREAL: '一段常见的编程助手总结（标题、加粗、行内代码、链接、有序与嵌套列表、删除线、表格、引用、代码块、分隔线），不规则块长与间隔，用来看 markdown 流式渲染',
  MDSHOW: '一篇含行内代码、链接、代码块、表格、公式、Mermaid、图片、列表的短文，慢速逐块流出，用来看 markdown 流式渲染（CHUNK<n> 每块字符数，GAP<n> 间隔毫秒）',
  'HOLD<n>': '与其他触发词同用：响应开始后先等 n 毫秒再出字，模拟隐藏思考后上游集中发送',
  LONGTEXT: '约 20KB markdown 长文本，慢速逐块流出',
  VISUALGALLERY: '一条回复里流出全部可视化块（yan-chart 各形态、stats、cards、record、flow、steps、mermaid、全部小部件范例与点阵动画、一个写错的 JSON），不规则块长（CHUNK<n> 每块最多字符数，GAP<n> 间隔毫秒，VGONLY=<块名,块名> 只流出这几块）',
  REPORTDEMO: '一段三层字色的汇报（主体、*附带说明*、**需要注意**），用来看汇报字色',
  MANYTOOLS: '连续 40 步，每步一句话加一次 bash 工具调用',
  BIGOUT: '一次 bash 输出 6000 行，期间分段停顿',
  'READFILE=<路径>': '用 read 工具读指定文件的 40 行（READOFFSET=<n> 从第 n 行读），用来看读取结果的显示与高亮',
  WRITES: '用 write 工具新建两个文件（notes/a.md、notes/b.md），再流出一句答复，用来看运行结束时的改动卡',
  FAIL: '返回 502，用来看模型错误与重试；FAILQUOTA 429 余额用完，FAILUSAGE 429 周用量上限，FAILAUTH 401，FAILHTML 503 网关错页，FAILNET 断开连接，FAILHANG 不响应，FAILFLAKY 前两次 502 之后成功，FAILMID 流到一半断开',
  APPROVAL: '一次命中危险规则的 bash（删除不存在的注册表项），用来看审批',
  APPROVALMULTI: '一次同时命中三条危险规则的 bash（强推不存在的分支、丢弃不存在的 stash、删除不存在的注册表项），用来看审批卡多原因与回执「等 N 项」',
  SUBAPPROVAL: '用 yan subagent start 派一个假模型子代理，子代理跑一条要审批的删除注册表命令（含 REVIEWALLOW 时子代理那次审阅放行），用来看子代理审批、审阅回执进主流和子代理行的审阅徽章',
  'REVIEWSLOW<n>': '与 APPROVAL 类触发词同用：守卫超时后的模型审阅先等 n 秒（缺省 20）再回，用来看「模型审阅中」卡片',
  QUESTION: '一次带 3 个选项的 question 提问，用来看问答卡的待回答与已回答',
  PHONE: '用 yan phone 依次查设备、读界面、按 Home 键（PHONEDEV=<序列号> 指定设备），用来验证手机操控走通 CLI 与宿主',
  MULTIASK: '一次只有一个多选字段的表单提问，自填答案走主输入框，用来看表单题接到输入框',
  KEYFAILOVER: '当前 Key 是 bad-key 时返回 401，换 Key 后正常回答，用来验证 Key 故障转移',
  KEYQUOTA: '当前 Key 是 broke-key 时返回 429 insufficient_quota，换 Key 后正常回答，用来验证余额不足时的 Key 故障转移',
  'USAGEIN=<n>': '消息以 USAGEIN=<n> 开头时，把这一次响应的 input tokens 报成 n（USAGEOUT=<n> 报 output tokens），用来触发自动压缩阈值',
  CRASHBASH: '跑一条 60 秒的 bash，用来测进程被杀后的历史与续接',
  SECRETASK: '先问密码，再用 bash 读密文环境变量，最后回答模型是否收到过测试密文，用来验证密文不进上下文',
  MOBILEDEMO: '先用 read 读一张仓库里的 PNG，再发一个多字段表单提问，最后流出带长行代码块的答复，用来看手机端看图、表单与代码',
  'CMDFILE=<路径>': '按 JSON 数组里的顺序逐条用 bash 工具跑命令（每步一条），用来让场景驱动 yan 命令序列',
  'TOOLFILE=<路径>': '按 JSON 数组里的顺序逐个调用工具（每项 { name, args, text?, chunkDelay? }，每步一个；text 先作为叙述流出，chunkDelay 是每 40 字参数之间的毫秒数，用来看慢参数），用来让场景给出任意内容的审批与提问；含 SLOWREPLY 时收尾答复改为慢速流出几行',
  BROWSERLOOP: '用 yan browser 连续导航（BROWSERURL1=<地址> BROWSERURL2=<地址> 轮流，BROWSERSTEPS<n> 步，默认 8），中间夹慢命令，用来看标签按会话归属与 agent 一轮内保持焦点',
  DEVSERVER: '在会话终端里起一个本地 http 服务（DEVSCRIPT=<脚本路径> DEVPORT=<端口>），再用 yan browser open 打开它，用来看本地服务发现与停止',
  TERMJOBS: '用 yan terminal run --background 起 5 个后台任务：长跑、约 20 秒后正常结束、约 20 秒后 exit 3、很长的只读命令、--timeout 5 超时，用来看后台任务列表与终端标签',
  BGTERMINAL: '用 yan terminal run --background 在后台跑一条 12 秒的命令（BGSECONDS<n> 改秒数；含 BGBUSY 时接着跑 11 步各 2 秒的 bash），看后台任务面板与结束后的宿主通知',
  TERMINAL: '用 yan terminal run 在会话终端里跑一条快命令、一条慢命令，再 list 一次，看终端面板自动打开与 agent 提示（含 DANGER 时改为一条要审批的删除注册表命令）',
  NARRATE: '仅 fake-anthropic/fake-narration（场景 meta.anthropic 打开）：三步，每步先思考，再以签名为 narration 的思考块写进度说明（第三步没有），再调用 bash，最后流出短答案，用来看旁白改判为正文',
  FLOW: '五步：每步先慢速思考，夹叙述与 bash（含无叙述步、慢参数），最后流出较长答案（含 SHORT 时答案很短），用来看消息流跳动与顺序',
  'STORM-<名字>': '压测：60 步（含 STEPS<n> 时为 n 步；含 ASK 时跑完先提一次两选项问题；含 SLOW 时每步慢速思考约 6 秒），每步快速思考、叙述、一次改项目文件（storm/）并输出 120 行的 bash，每 15 步一段表格与代码，最后流出约 20KB 长文',
  'CAMSHOT': '仿「拍照确认」：6 步（含 STEPS<n> 时为 n 步），每步一次快 bash、一次 read 读 DIR=<目录>（缺省为项目里 cam）下的 check<步>.png、一句叙述、一次约 20 秒的慢 bash；图片由场景预先放好',
  'SUBRESUME=<子代理 id>': '用 yan subagent send 续派指定子代理一条消息，再回一句，用来看续派后的归属与显示',
  SUBAGENTS: '先用 yan subagent start 派 4 个假模型子代理（SUBSTORM；写成 SUBAGENTS<n> 时派 n 个；含 SUBBAD 时子代理的模型请求断网；含 SUBLONG 时子代理每步多流出约 20KB 长文；含 SUBPAD<n> 时任务文本末尾补 n 个字符并经 --request-file 派发），再按 STORM 跑 60 步；含 THENREST 时派完只回一句话就结束本轮',
  'SUBSTORM-<名字>': '子代理压测：40 步，每步叙述加一次改文件（sub/）并输出 60 行的 bash；含 SUBLONG 时每步叙述后再流出约 20KB 长文',
  '<subagent-notification': '子代理完成回传只回一句，避免再次触发',
  WFDEMO: '用 yan workflow run 跑项目里的 wf-demo.js（场景预先放好；WFCONC<n> 改并发，默认 4），再回一句，用来看工作流运行卡',
  'WFRESUME=<运行 id>': '用 yan workflow resume 续跑指定工作流，再回一句',
  'WFREPLY<<<文本>>>': '工作流 model() 直接调用：原样回 <<< >>> 之间的文本（含 WFSLOW<毫秒> 时先等），用来造 JSON 结果与慢调用',
  WFAGENT: '工作流里的子代理：等 WFDELAY<毫秒>（默认 2500）后回一句；含 WFJSON 时最后交一个 ```json 代码块',
  '[砚宿主通知：工作流': '工作流完成或失败通知只回一句，避免再次触发',
  '<pending-action>': '守卫超时后的模型审阅请求：含 REVIEWALLOW 时回放行 JSON，否则回拦下 JSON',
  [SUGGESTION_MARKER]: '砚的「预测下一句」请求，固定回「继续下一步」'
}

function stormTag(text, word) {
  return new RegExp(`${word}-([A-Za-z0-9]+)`).exec(text)?.[1] ?? 'x'
}

function stormCommand(dir, tag, step, lines) {
  const touch = `mkdir -p ${dir} && for i in 1 2 3; do printf 'step ${step} ${tag} %s\\n' "$RANDOM" >> "${dir}/${tag}-$(( (${step} + i) % 12 )).txt"; done`
  const tracked = step % 10 === 0 ? ` && printf 'touch ${tag} ${step}\\n' >> README.md` : ''
  return `case "$PWD" in */debug/runs/*) ${touch}${tracked};; esac; seq -f 'out ${step} line %g ................................................' 1 ${lines}`
}

function stormNarration(step) {
  if (step % 15 !== 14) return `第 ${step + 1} 步：继续处理。`
  const rows = Array.from({ length: 8 }, (_, i) => `| ${step}-${i} | 值 ${i * step} | 状态 ${i % 3 ? '通过' : '待查'} |`).join('\n')
  return `第 ${step + 1} 步小结：\n\n| 项 | 值 | 状态 |\n| --- | --- | --- |\n${rows}\n\n\`\`\`ts\nconst step${step} = ${JSON.stringify({ step, ok: true })}\n\`\`\`\n`
}

function flowThinking(step) {
  const lines = [`Step ${step + 1}: weighing what to check next.`]
  for (let i = 1; i <= 9; i++) lines.push(`- consideration ${i} for step ${step + 1}: compare the ledger totals and the float rounding path before touching code.`)
  return lines.join('\n')
}

function flowAnswer(short) {
  const parts = ['## 修复结果\n\n金额改为以分为单位的整数计算，避免了浮点误差。\n\n']
  for (let i = 1; i <= (short ? 3 : 24); i++) parts.push(`- 第 ${i} 项：核对账本第 ${i} 行，金额与汇总一致，测试覆盖对应分支。\n`)
  parts.push('\n全部测试通过，最终答案结束。\n')
  return parts.join('')
}

const FLOW_STEPS = [
  { text: '先看看项目结构。', command: 'echo list files', description: '列出项目文件' },
  { text: '', command: 'echo read readme', description: '读取 README 与事件说明' },
  { text: '开始修复金额精度，先复现一次。', command: 'echo reproduce', description: '验证浮点误差复现数值', slowArgs: true },
  { text: '', command: 'echo run tests', description: '运行测试', slowArgs: true }
]

async function respond(res, text, done, requestNo) {
  const usage = usageFromText(text)
  const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  const id = `resp_${requestNo}`
  const output = []
  send({ type: 'response.created', response: { id, status: 'in_progress', output: [] } })
  const hold = Number(/HOLD(\d+)/.exec(text)?.[1] ?? 0)
  if (hold > 0) await sleep(hold)
  const streamText = async (content, chunk, delay) => {
    const index = output.length
    const item = { id: `msg_${requestNo}_${index}`, type: 'message', role: 'assistant', status: 'in_progress', content: [] }
    send({ type: 'response.output_item.added', output_index: index, item })
    send({ type: 'response.content_part.added', item_id: item.id, output_index: index, content_index: 0, part: { type: 'output_text', text: '' } })
    let seed = 7
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (let i = 0; i < content.length;) {
      const step = chunk < 0 ? 2 + Math.floor(next() * (-chunk - 1)) : chunk
      send({ type: 'response.output_text.delta', item_id: item.id, output_index: index, content_index: 0, delta: content.slice(i, i + step) })
      i += step
      if (delay) await sleep(chunk < 0 ? Math.round(delay * (0.3 + next() * 1.7)) : delay)
    }
    send({ type: 'response.output_text.done', item_id: item.id, output_index: index, content_index: 0, text: content })
    const finished = { ...item, status: 'completed', content: [{ type: 'output_text', text: content }] }
    send({ type: 'response.output_item.done', output_index: index, item: finished })
    output.push(finished)
  }
  const streamThinking = async (content, chunk, delay) => {
    const index = output.length
    const item = { id: `rs_${requestNo}_${index}`, type: 'reasoning', summary: [] }
    send({ type: 'response.output_item.added', output_index: index, item })
    send({ type: 'response.reasoning_summary_part.added', item_id: item.id, output_index: index, summary_index: 0, part: { type: 'summary_text', text: '' } })
    for (let i = 0; i < content.length; i += chunk) {
      send({ type: 'response.reasoning_summary_text.delta', item_id: item.id, output_index: index, summary_index: 0, delta: content.slice(i, i + chunk) })
      if (delay) await sleep(delay)
    }
    send({ type: 'response.reasoning_summary_text.done', item_id: item.id, output_index: index, summary_index: 0, text: content })
    const finished = { ...item, summary: [{ type: 'summary_text', text: content }] }
    send({ type: 'response.output_item.done', output_index: index, item: finished })
    output.push(finished)
  }
  const callTool = async (name, args, chunkDelay = 5) => {
    const index = output.length
    const item = { id: `fc_${requestNo}_${index}`, type: 'function_call', call_id: `call_${requestNo}_${index}`, name, arguments: '', status: 'in_progress' }
    send({ type: 'response.output_item.added', output_index: index, item })
    const raw = JSON.stringify(args)
    for (let i = 0; i < raw.length; i += 40) {
      send({ type: 'response.function_call_arguments.delta', item_id: item.id, output_index: index, delta: raw.slice(i, i + 40) })
      await sleep(chunkDelay)
    }
    send({ type: 'response.function_call_arguments.done', item_id: item.id, output_index: index, arguments: raw })
    const finished = { ...item, arguments: raw, status: 'completed' }
    send({ type: 'response.output_item.done', output_index: index, item: finished })
    output.push(finished)
  }
  const stormStep = async (dir, tag, step, lines) => {
    if (text.includes('SLOW')) await streamThinking(`Storm ${tag} step ${step + 1}: ` + 'slowly weigh the evidence before the next edit. '.repeat(10), 4, 50)
    else await streamThinking(`Storm ${tag} step ${step + 1}: ` + 'check the files, compare outputs, decide the next edit. '.repeat(5), 12, 8)
    await streamText(stormNarration(step), 6, 10)
    if (dir === 'sub' && text.includes('SUBLONG')) await streamText(longText(), 48, 8)
    await callTool('bash', { command: stormCommand(dir, tag, step + 1, lines), description: `storm ${tag} ${step + 1}` })
  }
  try {
    if (text.includes('<pending-action>') && text.includes('REVIEWSLOW')) await sleep(Number(/REVIEWSLOW(\d+)/.exec(text)?.[1] ?? 20) * 1000)
    if (text.includes('<pending-action>')) await streamText(text.includes('REVIEWALLOW') ? '{"decision":"allow","reason":"用户明确要求了这个操作"}' : '{"decision":"deny","reason":"用户没有要求删除注册表项"}', 20, 5)
    else if (text.includes(SUGGESTION_MARKER)) await streamText('继续下一步 | 80', 20, 5)
    else if (text.includes('[砚宿主通知：工作流')) await streamText('工作流的结果收到了。', 20, 10)
    else if (text.includes('<subagent-notification')) await streamText('好的，收到。', 20, 10)
    else if (/WFREPLY<<<[\s\S]*?>>>/.test(text)) {
      const slow = /WFSLOW(\d+)/.exec(text)
      if (slow) await sleep(Number(slow[1]))
      await streamText(/WFREPLY<<<([\s\S]*?)>>>/.exec(text)[1], 24, 5)
    } else if (/TOOLFILE=\S+/.test(text)) {
      const list = JSON.parse(readFileSync(/TOOLFILE=(\S+)/.exec(text)[1], 'utf8'))
      if (done < list.length) {
        if (list[done].text) await streamText(list[done].text, 12, 10)
        await callTool(list[done].name, list[done].args, Number(list[done].chunkDelay ?? 5))
      } else if (text.includes('SLOWREPLY')) await streamText(flowAnswer(true), 16, 25)
      else await streamText('工具都调用完了。', 20, 10)
    } else if (/CMDFILE=\S+/.test(text)) {
      const list = JSON.parse(readFileSync(/CMDFILE=(\S+)/.exec(text)[1], 'utf8'))
      if (done < list.length) await callTool('bash', { command: list[done], description: `命令 ${done + 1}` })
      else await streamText('命令都跑完了。', 20, 10)
    } else if (text.includes('WFAGENT')) {
      await sleep(Number(/WFDELAY(\d+)/.exec(text)?.[1] ?? 2500))
      const item = /WFITEM=(\S+)/.exec(text)?.[1] ?? 'x'
      if (text.includes('WFJSON')) await streamText(`看完了 ${item}。\n\n\`\`\`json\n${JSON.stringify({ item, ok: true, notes: [`${item} 没有问题`] })}\n\`\`\``, 24, 10)
      else await streamText(`${item} 处理完成。`, 20, 10)
    } else if (text.includes('WFDEMO')) {
      if (done < 1) await callTool('bash', { command: `yan workflow run --file wf-demo.js --concurrency ${/WFCONC(\d+)/.exec(text)?.[1] ?? 4}`, description: '运行工作流' })
      else await streamText('工作流已在后台运行，结束时宿主会发来通知。', 20, 10)
    } else if (/WFRESUME=wf-[0-9a-f]{8}/.test(text)) {
      if (done < 1) await callTool('bash', { command: `yan workflow resume --id ${/WFRESUME=(wf-[0-9a-f]{8})/.exec(text)[1]}`, description: '续跑工作流' })
      else await streamText('已续跑。', 20, 10)
    }
    else if (/SUBRESUME=sub-[0-9a-f]+/.test(text)) {
      if (done < 1) await callTool('bash', { command: `yan subagent send --id ${/SUBRESUME=(sub-[0-9a-f]+)/.exec(text)[1]} --message "请继续补充一句结论"`, description: 'resume subagent' })
      else await streamText('已续派。', 20, 10)
    } else if (text.includes('SUBSTORM')) {
      if (done < Number(/SUBSTEPS(\d+)/.exec(text)?.[1] ?? 40)) await stormStep('sub', stormTag(text, 'SUBSTORM'), done, 60)
      else await streamText('子任务四十步完成。', 20, 10)
    } else if (text.includes('ACPDELEGATE')) {
      if (done < 1) await callTool('bash', { command: 'yan subagent start --task "ACP_CHILD_FIXTURE" --model antigravity/pro', description: 'delegate to Antigravity fixture' })
      else await streamText('Pi 已派发 Antigravity 子代理。', 24, 10)
    } else if (text.includes('SUBAGENTS')) {
      const count = Number(/SUBAGENTS(\d+)/.exec(text)?.[1] ?? 4)
      const pad = Number(/SUBPAD(\d+)/.exec(text)?.[1] ?? 0)
      const subTask = `${text.includes('SUBBAD') ? 'FAILNET' : 'SUBSTORM'}-sub$i ${text.includes('SUBLONG') ? 'SUBLONG ' : ''}${/SUBSTEPS\d+/.exec(text)?.[0] ?? ''} 压测子任务`
      const startAll = pad > 0
        ? `pad=$(head -c ${pad} /dev/zero | tr '\\0' x); for i in $(seq 1 ${count}); do printf '{"task":"%s %s","title":"压测%s","model":"fake/fake-model"}' "${subTask}" "$pad" "$i" > .subpad-$i.json; yan subagent start --request-file .subpad-$i.json; done`
        : `for i in $(seq 1 ${count}); do yan subagent start --task "${subTask}" --title "压测$i" --model fake/fake-model; done`
      if (done < 1) await callTool('bash', { command: startAll, description: 'start subagents' })
      else if (text.includes('THENREST')) await streamText('子代理都派出去了，等它们做完再汇总。', 20, 10)
      else if (done < Number(/FGSTEPS(\d+)/.exec(text)?.[1] ?? 60) + 1) await stormStep('storm', stormTag(text, 'SUBAGENTS'), done - 1, 120)
      else await streamText(longText(), 24, 8)
    } else if (text.includes('CAMSHOT')) {
      const steps = Number(/STEPS(\d+)/.exec(text)?.[1] ?? 6)
      const step = Math.floor(done / 3)
      const phase = done % 3
      if (step >= steps) await streamText('拍照确认结束。', 20, 10)
      else if (phase === 0) await callTool('bash', { command: `echo shot ${step + 1}`, description: `拍照确认新取景 ${step + 1}` })
      else if (phase === 1) await callTool('read', { path: `${/DIR=(\S+)/.exec(text)?.[1] ?? 'cam'}/check${step + 1}.png` })
      else {
        await streamText(`第 ${step + 1} 张：手机屏幕现在约占画面宽度的 80%，比之前大了不少；接下来上机测试并统计采样行。`, 6, 20)
        await callTool('bash', { command: `sleep 20; echo run ${step + 1}`, description: `上机 v${step + 1} 并统计采样行` })
      }
    } else if (text.includes('STORM')) {
      const steps = Number(/STEPS(\d+)/.exec(text)?.[1] ?? 60)
      if (done < steps) await stormStep('storm', stormTag(text, 'STORM'), done, 120)
      else if (done === steps && text.includes('ASK')) await callTool('question', { question: `${stormTag(text, 'STORM')} 跑完了，下一步怎么做？`, options: ['继续', '停下'] })
      else await streamText(longText(), 24, 8)
    } else if (text.includes('MDCODE')) await streamText(mdCode(), -14, 22)
    else if (text.includes('MDREAL')) await streamText(mdReal(), -14, 22)
    else if (text.includes('VISUALGALLERY')) await streamText(galleryMarkdown(/VGONLY=([\w,-]+)/.exec(text)?.[1].split(',') ?? null), -Number(/CHUNK(\d+)/.exec(text)?.[1] ?? 40), Number(/GAP(\d+)/.exec(text)?.[1] ?? 14))
    else if (text.includes('MDSHOW')) await streamText(mdShow(), Number(/CHUNK(\d+)/.exec(text)?.[1] ?? 6), Number(/GAP(\d+)/.exec(text)?.[1] ?? 20))
    else if (text.includes('LONGTEXT')) await streamText(longText(), 12, 15)
    else if (text.includes('REPORTDEMO')) await streamText(reportDemo(), 40, 10)
    else if (text.includes('MANYTOOLS')) {
      if (done < 40) {
        await streamText(`第 ${done + 1} 步。`, 20, 0)
        await callTool('bash', { command: `echo step ${done + 1}`, description: `step ${done + 1}` })
      } else await streamText('四十步都完成了。', 20, 10)
    } else if (text.includes('FLOW')) {
      await streamThinking(flowThinking(done), 24, 45)
      const step = FLOW_STEPS[done]
      if (step) {
        if (step.text) await streamText(step.text, 6, 30)
        await callTool('bash', { command: step.command, description: step.description }, step.slowArgs ? 300 : 5)
      } else await streamText(flowAnswer(text.includes('SHORT')), 16, 25)
    } else if (/READFILE=\S+/.test(text)) {
      const path = /READFILE=(\S+)/.exec(text)[1]
      const offset = Number(/READOFFSET=(\d+)/.exec(text)?.[1] ?? 0)
      if (done < 1) await callTool('read', offset ? { path, offset, limit: 40 } : { path, limit: 40 })
      else await streamText('读完了。', 6, 30)
    } else if (text.includes('WRITES')) {
      if (done < 2) await callTool('write', { path: `notes/${done ? 'b' : 'a'}.md`, content: Array.from({ length: 6 + done * 4 }, (_, i) => `第 ${i + 1} 行`).join('\n') + '\n' })
      else await streamText('两个文件都写好了。', 6, 30)
    } else if (text.includes('BIGOUT')) {
      if (done < 1) await callTool('bash', { command: 'for i in $(seq 1 6000); do echo "line $i ................................................................"; if [ $((i % 400)) -eq 0 ]; then sleep 0.25; fi; done', description: 'long output' })
      else await streamText('长输出结束。', 20, 10)
    } else if (text.includes('SUBAPPROVALCHILD')) {
      if (done < 1) await callTool('bash', { command: 'reg delete "HKCU\\Software\\InkstoneSubagentApproval" /f', description: 'subagent approval probe' })
      else await streamText('子代理的审批测试结束。', 20, 10)
    } else if (text.includes('SUBAPPROVAL')) {
      const allow = text.includes('REVIEWALLOW') ? ' REVIEWALLOW' : ''
      if (done < 1) await callTool('bash', { command: `yan subagent start --task "SUBAPPROVALCHILD${allow} 删除测试用的注册表项" --title "审批子代理" --model fake/fake-model`, description: 'start approval subagent' })
      else await streamText('子代理已派出，等它回报。', 20, 10)
    } else if (text.includes('APPROVALMULTI')) {
      if (done < 1) await callTool('bash', { command: 'git push --force origin inkstone-approval-probe; git stash drop "stash@{99}"; reg delete "HKCU\\Software\\InkstoneApprovalTest" /f', description: 'multi-reason approval probe' })
      else await streamText('多原因审批测试结束。', 20, 10)
    } else if (text.includes('APPROVAL')) {
      if (done < 1) await callTool('bash', { command: 'reg delete "HKCU\\Software\\InkstoneApprovalTest" /f', description: 'approval probe' })
      else await streamText('审批测试结束。', 20, 10)
    } else if (text.includes('BROWSERLOOP')) {
      const urls = [/BROWSERURL1=(\S+)/.exec(text)?.[1], /BROWSERURL2=(\S+)/.exec(text)?.[1]].filter(Boolean)
      const steps = Number(/BROWSERSTEPS(\d+)/.exec(text)?.[1] ?? 8)
      if (done < steps && urls.length) {
        await streamText(`导航第 ${done + 1} 步。`, 20, 0)
        await callTool('bash', { command: `yan browser navigate --url ${urls[done % urls.length]}`, description: '导航' })
      } else await streamText('导航结束。', 20, 10)
    } else if (text.includes('DEVSERVER')) {
      const script = /DEVSCRIPT=(\S+)/.exec(text)?.[1]
      const port = /DEVPORT=(\d+)/.exec(text)?.[1]
      const steps = [
        { command: `yan terminal run --command 'node ${script} ${port}' --quiet 3`, description: '在终端里起本地服务' },
        { command: `yan browser open --url http://127.0.0.1:${port}/`, description: '在内置浏览器打开' }
      ]
      if (done < steps.length && script && port) {
        await streamText(`服务第 ${done + 1} 步。`, 20, 0)
        await callTool('bash', steps[done])
      } else await streamText('服务已起。', 20, 10)
    } else if (text.includes('TERMJOBS')) {
      const steps = [
        { command: `yan terminal run --command 'Write-Output "dev server ready on 5173"; Start-Sleep -Seconds 900' --background --title dev`, description: '后台长任务' },
        { command: `yan terminal run --command 'Write-Output "build start"; Start-Sleep -Seconds 20; Write-Output "build ok"' --background`, description: '后台短任务' },
        { command: `yan terminal run --command 'Write-Output "tests start"; Start-Sleep -Seconds 20; exit 3' --background`, description: '后台失败任务' },
        { command: `yan terminal run --command 'Get-ChildItem -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 } | Sort-Object Length -Descending | Select-Object -First 20 FullName, Length, LastWriteTime | Format-Table -AutoSize; Start-Sleep -Seconds 900' --background`, description: '很长的后台命令' },
        { command: `yan terminal run --command 'Write-Output "waiting for port"; Start-Sleep -Seconds 900' --background --timeout 5`, description: '会超时的后台任务' }
      ]
      if (done < steps.length) {
        await streamText(`后台第 ${done + 1} 步。`, 20, 0)
        await callTool('bash', steps[done])
      } else await streamText('后台任务都起来了。', 20, 10)
    } else if (text.includes('BGTERMINAL')) {
      if (done < 1) {
        await streamText('把长命令放到后台。', 20, 0)
        const seconds = /BGSECONDS(\d+)/.exec(text)?.[1] ?? '12'
        await callTool('bash', { command: `yan terminal run --command 'Write-Output "bg-start"; Start-Sleep -Seconds ${seconds}; Write-Output "bg-done"' --background`, description: '后台跑长命令' })
      } else if (text.includes('BGBUSY') && done < 12) {
        await streamText(`接着做第 ${done} 件事。`, 20, 0)
        await callTool('bash', { command: 'sleep 2', description: '后台命令运行期间继续干活' })
      } else await streamText('已在后台运行，结束后会收到通知。', 20, 10)
    } else if (text.includes('TERMINAL')) {
      const steps = text.includes('DANGER')
        ? [{ command: `yan terminal run --command 'reg delete "HKCU\\Software\\InkstoneTerminalApproval" /f'`, description: '终端里删除注册表项' }]
        : [
            { command: `yan terminal run --command 'Write-Output "agent-terminal-ok"; Get-ChildItem -Name | Select-Object -First 5'`, description: '在会话终端里列文件' },
            { command: `yan terminal run --command 'Start-Sleep -Seconds 3; Write-Output "slow-done"'`, description: '终端里跑一条慢命令' },
            { command: 'yan terminal list', description: '查看会话终端' }
          ]
      if (done < steps.length) {
        await streamText(`终端第 ${done + 1} 步。`, 20, 0)
        await callTool('bash', steps[done])
      } else await streamText('终端测试结束。', 20, 10)
    } else if (text.includes('MOBILEDEMO')) {
      if (done < 1) await callTool('read', { path: resolve(import.meta.dirname, '../../build/icon.png') })
      else if (done < 2) await callTool('question', { question: '发布前还要确认几件事：版本号怎么定、哪些平台要打包、什么时候发，另外有没有要写进更新说明的。', fields: [
        { name: 'bump', label: '版本号', kind: 'choice', options: ['补丁 0.14.1', '次版本 0.15.0'] },
        { name: 'platforms', label: '打包平台', kind: 'multi', options: ['Windows', 'macOS', 'Linux', 'Android'] },
        { name: 'date', label: '发布日期', kind: 'date' },
        { name: 'retries', label: '失败重试次数', kind: 'range', min: 0, max: 5 },
        { name: 'notes', label: '更新说明补充', kind: 'text', optional: true }
      ] })
      else await streamText('收到。打包脚本大致是这样：\n\n```ts\nexport async function packageAll(platforms: string[], version: string, options: { sign: boolean; publish: boolean; retries: number }): Promise<void> { for (const platform of platforms) await runBuild(platform, version, options) }\nconst veryLongConfigurationLine = { appId: "com.inkstone.desktop", productName: "Inkstone", artifactName: "${productName}-${version}-${os}-${arch}.${ext}" }\n```\n\n上面第一行很长，手机上应该能横向滑动。', 20, 10)
    } else if (text.includes('CRASHBASH')) {
      if (done < 1) await callTool('bash', { command: 'echo before; sleep 60; echo after', description: '长时间命令，用来测强杀' })
      else await streamText('命令结束。', 20, 10)
    } else if (text.includes('SECRETASK')) {
      if (done < 1) await callTool('question', { question: '请提供数据库密码' })
      else if (done === 1) await callTool('bash', { command: 'echo "pw=$YAN_SECRET_VALUE"; printf %s "$YAN_SECRET_VALUE" | base64', description: '读取密文环境变量' })
      else await streamText(secretMarkerSeen ? 'MODEL-SAW-SECRET' : 'MODEL-CLEAN', 20, 10)
    } else if (text.includes('PHONE')) {
      const dev = /PHONEDEV=(\S+)/.exec(text)?.[1]
      const flag = dev ? ` --device ${dev}` : ''
      const steps = [
        { command: 'yan phone devices', description: '查连着的手机' },
        { command: `yan phone ui${flag}`, description: '读手机界面' },
        { command: `yan phone key --key home${flag}`, description: '手机回到桌面' }
      ]
      if (done < steps.length) {
        await streamText(`手机第 ${done + 1} 步。`, 20, 0)
        await callTool('bash', steps[done])
      } else await streamText('手机测试结束。', 20, 10)
    } else if (text.includes('MULTIASK')) {
      if (done < 1) await callTool('question', { question: '按键还有几处和微信不同，要改成微信那样的勾选上：', fields: [
        { name: 'keys', label: '要跟微信一致的按键', kind: 'multi', options: ['第二行左右各缩进半个键', '第三行左下角换成 Shift', '底行去掉「符」键'] }
      ] })
      else await streamText('收到你的选择。', 20, 10)
    } else if (text.includes('QUESTION')) {
      if (done < 1) await callTool('question', { question: '会话栏（环境/统计/上下文/更改那一列）和右栏，你想要哪种？现在的逻辑是右栏一打开会话栏就让位隐藏，而右栏的「概览」标签又和会话栏内容重复。', options: ['两者共存：右栏打开时会话栏照常显示（窗口太窄才让位），右栏去掉重复的「概览」', '合并：去掉独立会话栏，概览变成右栏固定的第一个标签（T3 式只有一个右侧区域）', '保持现状'] })
      else await streamText('好的，按你的选择来。', 20, 10)
    } else if (text.includes('DECIDEYN')) await streamText('改动都做好了，检查也过了。\n\n要提交并推送吗？推送后我会看一下 CI 是否变绿。', 20, 10)
    else if (text.includes('DECIDEOR')) await streamText('有两种改法。\n\n保持白名单还是删掉检查？', 20, 10)
    else await streamText('好的，收到。', 20, 10)
  } catch {}
  send({ type: 'response.completed', response: { id, status: 'completed', output, usage: { input_tokens: usage.input, output_tokens: usage.output, total_tokens: usage.input + usage.output, input_tokens_details: { cached_tokens: 0 } } } })
  res.end()
}

const pbVarint = (value) => {
  const out = []
  while (value >= 128) {
    out.push((value % 128) | 128)
    value = Math.floor(value / 128)
  }
  out.push(value)
  return out
}
const pbLen = (field, bytes) => [...pbVarint(field * 8 + 2), ...pbVarint(bytes.length), ...bytes]
const pbInt = (field, value) => [...pbVarint(field * 8), ...pbVarint(value)]

export function fakeThinkingSignature(kind, seed = 0) {
  const inner = pbLen(1, [...pbInt(1, 19), ...pbInt(3, 2), ...pbInt(7, 1), ...pbLen(8, [...Buffer.from(kind)])])
  const filler = Array.from({ length: 96 }, (_, i) => (i * 31 + seed * 17) % 256)
  return Buffer.from([...pbInt(1, 4), ...pbLen(2, [...inner, ...pbLen(2, filler)])]).toString('base64')
}

function anthropicTurn(messages) {
  let done = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'user') continue
    const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
    const text = content.filter((part) => part.type === 'text').map((part) => part.text ?? '').join('')
    done += content.filter((part) => part.type === 'tool_result').length
    if (text && !content.some((part) => part.type === 'tool_result')) return { text, done }
  }
  return { text: '', done }
}

const NARRATE_STEPS = [
  { narration: '先看看项目结构，确认金额是在哪一层算的。\n\n', command: 'echo list files', description: '列出项目文件' },
  { narration: '金额用浮点累加，先复现一次误差，再改成按分计算。\n\n', command: 'echo reproduce', description: '复现浮点误差' },
  { narration: '', command: 'echo run tests', description: '运行测试' }
]

async function respondAnthropic(res, messages, requestNo) {
  const { text, done } = anthropicTurn(messages)
  const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  let index = 0
  send({ type: 'message_start', message: { id: `msg_${requestNo}`, type: 'message', role: 'assistant', model: 'fake-narration', content: [], usage: { input_tokens: 100, output_tokens: 1 } } })
  const block = async (start, deltas, delay, signature) => {
    const at = index++
    send({ type: 'content_block_start', index: at, content_block: start })
    for (const delta of deltas) {
      send({ type: 'content_block_delta', index: at, delta })
      if (delay) await sleep(delay)
    }
    if (signature) send({ type: 'content_block_delta', index: at, delta: { type: 'signature_delta', signature } })
    send({ type: 'content_block_stop', index: at })
  }
  const pieces = (value, size) => Array.from({ length: Math.ceil(value.length / size) }, (_, i) => value.slice(i * size, (i + 1) * size))
  const thinking = (value, kind, size, delay) => block({ type: 'thinking', thinking: '', signature: '' }, pieces(value, size).map((part) => ({ type: 'thinking_delta', thinking: part })), delay, fakeThinkingSignature(kind, requestNo))
  const say = (value, size, delay) => block({ type: 'text', text: '' }, pieces(value, size).map((part) => ({ type: 'text_delta', text: part })), delay)
  let stop = 'end_turn'
  if (text.includes('NARRATE')) {
    const step = NARRATE_STEPS[done]
    await thinking(`${flowThinking(done)}\n\n`, 'thinking', 24, 40)
    if (step) {
      if (step.narration) await thinking(step.narration, 'narration', 4, 70)
      await block({ type: 'tool_use', id: `toolu_${requestNo}_${done}`, name: 'bash', input: {} }, pieces(JSON.stringify({ command: step.command, description: step.description }), 20).map((part) => ({ type: 'input_json_delta', partial_json: part })), 120)
      stop = 'tool_use'
    } else await say(flowAnswer(true), 16, 25)
  } else await say('好的，收到。', 20, 10)
  send({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 50 } })
  send({ type: 'message_stop' })
  res.end()
}

export function startFakeModel(port = 0) {
  const requests = []
  const flaky = new Map()
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      if (body.includes(SECRET_TEST_MARKER)) secretMarkerSeen = true
      let json = {}
      try { json = JSON.parse(body) } catch {}
      if (String(req.url ?? '').includes('/messages')) {
        const turn = anthropicTurn(Array.isArray(json.messages) ? json.messages : [])
        requests.push({ at: Date.now(), text: turn.text.slice(0, 40), done: turn.done, anthropic: true })
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        void respondAnthropic(res, Array.isArray(json.messages) ? json.messages : [], requests.length).catch(() => res.end())
        return
      }
      const input = Array.isArray(json.input) ? json.input : []
      const text = lastUserText(input)
      if (text === '切回 pi 后接着聊') {
        const priorAcp = input.some(item => item.role === 'assistant' && JSON.stringify(item.content).includes('上下文收到 · pro'))
        requests.push({ at: Date.now(), text, priorAcp })
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        void respond(res, text, 0, requests.length)
        return
      }
      const done = toolOutputsSinceUser(input)
      const images = JSON.stringify(input).split('"input_image"').length - 1
      requests.push({ at: Date.now(), text: text.slice(0, 40), usage: usageFromText(text), done, tools: (json.tools ?? []).length, toolChoice: json.tool_choice, images, unpairedCalls: input.filter((item) => item?.type === 'function_call' && !input.some((o) => o?.type === 'function_call_output' && o.call_id === item.call_id)).length, instructions: String(json.instructions ?? '') + JSON.stringify(input.filter((item) => item?.role === 'system' || item?.role === 'developer')) })
      const summaryDelay = Number(process.env.YAN_FAKE_SUMMARY_DELAY_MS)
      const requestDelay = Number(process.env.YAN_FAKE_REQUEST_DELAY_MS)
      if (text.startsWith('Stop here. Do not call any tool')) { if (summaryDelay > 0) await sleep(summaryDelay) } else if (requestDelay > 0) await sleep(requestDelay)
      if ((text.startsWith('Stop here. Do not call any tool') || text.startsWith('<conversation>')) && process.env.YAN_FAKE_SUMMARY_FAIL) {
        res.writeHead(502, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'fake summary failure (YAN_FAKE_SUMMARY_FAIL)' } }))
        return
      }
      // 子代理完成通知会原样带上子任务文本，里面的 FAIL 触发词不该再让主会话出错
      const failText = text.includes('<subagent-notification') ? '' : text
      const failTag = /FAIL[A-Z0-9]+/.exec(failText)?.[0]
      const flakyKey = text.slice(0, 40)
      if (failTag === 'FAILQUOTA') {
        res.writeHead(429, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { type: 'insufficient_quota', code: 'insufficient_quota', message: 'You exceeded your current quota, please check your plan and billing details.' } }))
        return
      }
      if (failTag === 'FAILUSAGE') {
        res.writeHead(429, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { type: 'rate_limit_error', code: 'usage_limit', message: "You've hit your weekly usage limit. Your limit resets at 5pm." } }))
        return
      }
      if (text.includes('KEYQUOTA') && String(req.headers.authorization ?? '').includes('broke-key')) {
        res.writeHead(429, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { type: 'insufficient_quota', code: 'insufficient_quota', message: 'You exceeded your current quota, please check your plan and billing details.' } }))
        return
      }
      if (text.includes('KEYFAILOVER') && String(req.headers.authorization ?? '').includes('bad-key')) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }))
        return
      }
      if (failTag === 'FAILAUTH') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }))
        return
      }
      if (failTag === 'FAILHTML') {
        res.writeHead(503, { 'content-type': 'text/html' })
        res.end('<html><body><h1>503 Service Unavailable</h1><pre>at upstream.connect (proxy.js:42:13)</pre></body></html>')
        return
      }
      if (failTag === 'FAILNET') {
        req.socket.destroy()
        return
      }
      if (failTag === 'FAILHANG') return
      if (failTag === 'FAILFLAKY') {
        flaky.set(flakyKey, (flaky.get(flakyKey) ?? 0) + 1)
        if (flaky.get(flakyKey) <= 2) {
          res.writeHead(502, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'fake flaky upstream failure' } }))
          return
        }
      }
      if (failTag === 'FAILMID') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
        send({ type: 'response.created', response: { id: 'resp_mid', status: 'in_progress', output: [] } })
        const item = { id: 'msg_mid', type: 'message', role: 'assistant', status: 'in_progress', content: [] }
        send({ type: 'response.output_item.added', output_index: 0, item })
        send({ type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '' } })
        send({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: '已经写到一半的回答，然后连接断开' })
        setTimeout(() => req.socket.destroy(), 600)
        return
      }
      if (failText.includes('FAIL') && failTag !== 'FAILFLAKY') {
        res.writeHead(502, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'fake upstream failure' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      void respond(res, text, done, requests.length)
    })
  })
  return new Promise((done) => server.listen(port, '127.0.0.1', () => done({ server, port: server.address().port, requests })))
}
