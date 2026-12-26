import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const script = await compile('src/main/workflows/script.ts')
  const options = await compile('src/main/workflows/agent-options.ts')
  const { checkWorkflowScript, validateMeta, forbiddenImportAt } = script
  const { normalizeAgentCall, promptHash, subagentStartParams } = options
  const longPrompt = '很长的工作流任务说明。'.repeat(20_000)
  const throws = (fn, pattern) => {
    try {
      fn()
      return false
    } catch (error) {
      return pattern.test(String(error?.message ?? error))
    }
  }

  const good = `export const meta = {
  name: 'audit',
  description: "逐个审计",
  phases: ['侦察', \`复核\`],
}
phase('侦察')
const r = await agent('看一下', { readOnly: true })
return r
`
  const checked = checkWorkflowScript(good)
  ok(checked.ok && checked.meta.name === 'audit' && checked.meta.description === '逐个审计', '合法脚本通过并取出 meta', JSON.stringify(checked))
  ok(checked.ok && checked.meta.phases.join('|') === '侦察|复核', 'phases 支持无插值的模板字符串')
  ok(checked.ok && checked.code.length === good.length && checked.code.startsWith('       const meta'), 'export 替换成等长空白，行列号不变')
  ok(checkWorkflowScript(`// 头注释\n/* 块注释 */\n${good}`).ok, 'meta 前可以有注释')
  ok(checkWorkflowScript(`\uFEFF${good}`).ok, '容忍 BOM')

  const bad = (source, pattern, label) => {
    const result = checkWorkflowScript(source)
    ok(!result.ok && pattern.test(result.error), label, JSON.stringify(result))
  }
  bad('', /空/, '空脚本报错')
  bad(`const x = 1\nexport const meta = { name: 'a', description: 'b' }`, /首条语句/, 'meta 不是首条语句时报错')
  bad(`export const meta = { name: NAME, description: 'b' }`, /纯字面量/, 'meta 用变量报错')
  bad(`export const meta = { name: make(), description: 'b' }`, /纯字面量/, 'meta 用函数调用报错')
  bad(`export const meta = { ...base, name: 'a', description: 'b' }`, /展开/, 'meta 用展开报错')
  bad(`export const meta = { [k]: 'a', description: 'b' }`, /计算属性/, 'meta 用计算属性名报错')
  bad(`export const meta = { name, description: 'b' }`, /简写/, 'meta 用简写属性报错')
  bad('export const meta = { name: `a${x}`, description: \'b\' }', /模板字符串/, 'meta 模板字符串带插值报错')
  ok(checkWorkflowScript(`export const meta = { name: 'a' }`).ok, '缺 description 时放宽允许，默认空串')
  bad(`export const meta = { description: 'b' }`, /name/, '缺 name 报错')
  ok(checkWorkflowScript(`export const meta = { name: 'a', description: 'b', version: 1 }`).ok, '多余的 meta 键不再报错')
  bad(`export const meta = { name: 'a', description: 'b', phases: ['x', 'x'] }`, /重复/, '重复阶段名报错')
  bad(`export const meta = { name: 'a', description: 'b', phases: 'x' }`, /phases/, 'phases 不是数组报错')
  bad(`export const meta = { name: '${'n'.repeat(121)}', description: 'b' }`, /120/, 'name 超长报错')
  bad(`export const meta = { name: 'a', description: 'b' }\nconst m = await import('node:fs')`, /第 2 行用了 import/, '动态 import() 被拒并给出行号')
  bad(`export const meta = { name: 'a', description: 'b' }\nimport fs from 'node:fs'`, /import/, '静态 import 被拒')
  bad(`export const meta = { name: 'a', description: 'b' }\nconst = 1`, /语法错误/, '语法错误在启动前报出')
  bad(`export const meta = { name: 'a', description: 'b' }\n${'x'.repeat(200_001)}`, /200000/, '脚本超长报错')

  ok(checkWorkflowScript(`export const meta = { name: 'a', description: 'b' }\nconst s = 'import x'\n// import y\nconst o = { important: 1 }\nconst re = /import/\nreturn \`import \${s}\``).ok, '字符串、注释、正则、模板里的 import 字样不误报')
  ok(forbiddenImportAt('a.import(1)') < 0, '属性名 .import 不算 import')
  ok(forbiddenImportAt('const x = `${ import("a") }`') >= 0, '模板插值里的 import() 仍会拦下')
  for (const [label, code] of [
    ['展开语法', `const list = [...import('node:fs').catch(() => [])]`],
    ['自增后的除号', `let a = 1\nconst b = a++ / import('node:fs') / 1`],
    ['对象字面量后的除号', `const c = {} / import('node:fs') / 1`],
    ['除号后的引号', `let a = 1\na++ / '/'; import('node:fs') //'`],
    ['属性名像关键字', `const a = { return: 1 }\na.return / import('node:fs') / 1`],
    ['HTML 式注释里的反引号', 'const a = 1\n<!-- `\nimport("node:fs")\n<!-- `'],
    ['中间夹注释', `const a = import/* x */('node:fs')`]
  ]) ok(forbiddenImportAt(code) >= 0, `import() 藏在「${label}」后面也会拦下`)
  ok(forbiddenImportAt(`const p = "用 import('x') 动态加载"\nconst re = /import\\('/\nreturn p.replace(re, '')`) < 0, '提示词和正则里提到 import() 不误报')
  ok(validateMeta({ name: ' a ', description: ' b ' }).ok, 'name 与 description 会去掉首尾空白')

  const call = normalizeAgentCall('  看一下  ', { label: '标题', model: 'openai/gpt-x', thinking: 'HIGH', readOnly: true, timeoutMinutes: 5, goal: 'g', deliverables: ['d1', ' '], sources: ['s'], boundary: 'b' })
  ok(call.prompt === '看一下' && call.options.thinking === 'high' && call.options.deliverables.length === 1, '选项规范化', JSON.stringify(call))
  ok(throws(() => normalizeAgentCall('x', { stallMs: 1 }), /不认识的选项：stallMs/), '未知选项报错')
  ok(throws(() => normalizeAgentCall('', {}), /prompt/), '空 prompt 报错')
  ok(normalizeAgentCall(longPrompt, {}).prompt === longPrompt, '很长的 prompt 也能作为工作流 agent() 的任务')
  const longGoal = normalizeAgentCall('x', { goal: longPrompt })
  ok(longGoal.options.goal === longPrompt.trim() && subagentStartParams(longGoal.prompt, longGoal.options).brief.goal === longPrompt.trim(), '很长的 goal 不再被 agent() 拒绝，原样进入 brief')
  ok(throws(() => normalizeAgentCall('x', { boundary: 'b'.repeat(2001) }), /boundary 超过 2000/), '边界说明仍保留 2000 字符上限，调用 agent() 时立即报错')
  ok(throws(() => normalizeAgentCall('x', { readOnly: true, isolation: 'worktree' }), /不能同时用/), 'readOnly 与 worktree 冲突报错')
  ok(throws(() => normalizeAgentCall('x', { isolation: 'docker' }), /isolation/), '不支持的 isolation 报错')
  ok(throws(() => normalizeAgentCall('x', { timeoutMinutes: 0 }), /1–60/) && throws(() => normalizeAgentCall('x', { timeoutMinutes: 61 }), /1–60/), 'timeoutMinutes 超范围报错')
  ok(throws(() => normalizeAgentCall('x', { thinking: 'ultra' }), /thinking/), '不认识的 thinking 报错')
  ok(normalizeAgentCall('x', { schema: { type: 'object', properties: { n: { type: 'integer', minimum: 0 }, s: { anyOf: [{ const: 'a' }, { type: 'string', minLength: 2 }] } } } }).options.schema.properties.n.minimum === 0, 'schema 支持数值、长度与组合关键字')
  for (const [schema, key] of [[{ type: 'object', minProperties: 1 }, 'minProperties'], [{ type: 'object', requred: ['a'] }, 'requred'], [{ $ref: '#/$defs/A' }, '\\$ref'], [{ type: 'string', pattern: '^(a+)+$' }, 'pattern'], [{ anyOf: [{ format: 'email' }] }, 'format']]) {
    ok(throws(() => normalizeAgentCall('x', { schema }), new RegExp(key + ' 不支持')), 'schema 没有实现或拼错的关键字报错：' + key)
  }
  ok(throws(() => normalizeAgentCall('x', { schema: { minLength: '3' } }), /非负整数/) && throws(() => normalizeAgentCall('x', { schema: { exclusiveMinimum: true } }), /必须是数字/), 'schema 限制值类型写错时报错，不悄悄失效')
  ok(throws(() => normalizeAgentCall('x', { schema: { type: 'bogus' } }), /不认识/), 'schema 非法 type 仍报错')
  const { extractJson } = await compile('src/main/workflows/schema.ts')
  const fenced = (body) => '```json\n' + body + '\n```'
  ok(extractJson('草稿\n' + fenced('{"score":1}') + '\n最终\n' + fenced('{"score":2}')).value?.score === 2, '取最后一个 json 块')
  ok(!extractJson('草稿\n' + fenced('{"score":1}') + '\n最终\n' + fenced('{"score":9,}')).ok, '最后一块写坏时报错，不退回草稿')
  ok(!extractJson(fenced('{"score":1}') + '\n最终\n```json\n{"score":9').ok, '最后一块没写完时报错，不退回草稿')
  ok(extractJson('结果如下：\n{"items":[{"id":1}]}\n以上。').value?.items?.length === 1, '没有代码块时接受独占整行的完整 JSON')
  ok(!extractJson('{"items":[{"id":1},{"id":2}],"x":').ok, '截断的 JSON 不取内层片段')
  ok(!extractJson('没有结论，见 [1]').ok, '行内引用编号不当成 JSON')
  const longWithSchema = normalizeAgentCall(longPrompt, { schema: { type: 'object' } })
  ok(longWithSchema.prompt === longPrompt && subagentStartParams(longWithSchema.prompt, longWithSchema.options).task.startsWith(longPrompt), '很长的 prompt 加 schema 说明也能作为子代理任务')
  ok(normalizeAgentCall('x', { isolation: 'none' }).options.isolation === 'none' && subagentStartParams('x', { isolation: 'none' }).isolation === 'none', "isolation: 'none' 原样传给子代理：同目录运行，不自动进 worktree")

  const params = subagentStartParams('看一下', { label: 'L', model: 'm', thinking: 'low', isolation: 'worktree', timeoutMinutes: 9, goal: 'g', sources: ['s'], deliverables: ['d'], boundary: 'b' })
  ok(params.task === '看一下' && params.title === 'L' && params.model === 'm' && params.thinking === 'low' && params.isolation === 'worktree' && params.readOnly === undefined, '选项映射到子代理启动参数', JSON.stringify(params))
  ok(params.brief.goal === 'g' && params.brief.timeoutMinutes === 9 && params.brief.sources[0] === 's' && params.brief.deliverables[0] === 'd' && params.brief.boundary === 'b', 'goal/deliverables/sources/boundary/timeoutMinutes 进 brief')
  ok(subagentStartParams('x', { readOnly: true }).readOnly === true, 'readOnly 映射为只读子代理')
  const withSchema = subagentStartParams('x', { schema: { type: 'object', required: ['a'] } })
  ok(withSchema.task.startsWith('x\n\n') && withSchema.task.includes('```json') && withSchema.task.includes('"required":["a"]'), 'schema 时任务末尾要求只交一个 JSON 代码块')

  const base = promptHash('p', { readOnly: true, schema: { b: 1, a: 2 } })
  ok(base === promptHash('p', { schema: { a: 2, b: 1 }, readOnly: true, label: '别的标题', timeoutMinutes: 30 }), '哈希不受键顺序、label、timeoutMinutes 影响')
  ok(base !== promptHash('q', { readOnly: true, schema: { b: 1, a: 2 } }) && base !== promptHash('p', { schema: { b: 1, a: 2 } }) && base !== promptHash('p', { readOnly: true, schema: { b: 1, a: 2 }, model: 'm' }), '提示词、只读、模型变化会改变哈希')
})
