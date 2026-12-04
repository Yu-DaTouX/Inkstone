import { runSuite } from './lib/test-suite.mjs'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MAX_OWN_SKILL_DOC_BYTES = 6500
const RETIRED_SKILL_DOCS = ['widget-examples.md', 'ultracode.md']

function extractFences(markdown) {
  const fences = []
  const re = /^```([a-z0-9-]+)[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm
  for (const match of markdown.matchAll(re)) {
    fences.push({ lang: match[1], body: match[2] })
  }
  return fences
}

function ownSkillDocs() {
  const docs = []
  for (const entry of readdirSync('resources/skills', { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join('resources/skills', entry.name)
    for (const file of readdirSync(dir)) {
      if (file.endsWith('.md')) docs.push(join(dir, file).replace(/\\/g, '/'))
    }
  }
  const comfySkill = 'integrations/comfyui/skills/comfyui/SKILL.md'
  if (existsSync(comfySkill)) docs.push(comfySkill)
  return docs.sort()
}

function parseYanGroups() {
  const text = readFileSync('resources/yan-cli/yan.mjs', 'utf8')
  const groups = new Set()
  for (const m of text.matchAll(/^\s+yan\s+([a-z][a-z0-9-]*)\b/gm)) groups.add(m[1])
  const groupBlock = text.match(/const GROUP_USAGE = \{([\s\S]*?)\n\}/)?.[1] ?? ''
  for (const m of groupBlock.matchAll(/^\s{2}([a-z][a-z0-9-]*):/gm)) groups.add(m[1])
  return groups
}

await runSuite(import.meta.url, async (ok, compile) => {
  const visual = await compile('src/shared/visual-blocks.ts')
  const wfScript = await compile('src/main/workflows/script.ts')

  const docs = ownSkillDocs()
  const skillEntries = docs.filter((p) => p.endsWith('/SKILL.md'))
  ok(skillEntries.length >= 9, '扫描到所有随包自有技能 SKILL.md', `found ${skillEntries.length}`)

  const badFrontmatter = []
  for (const file of skillEntries) {
    const text = readFileSync(file, 'utf8')
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ''
    if (!/^name:\s*\S+/m.test(fm) || !/^description:\s*\S+/m.test(fm)) badFrontmatter.push(file)
  }
  ok(badFrontmatter.length === 0, '所有自有技能 SKILL.md 具备有效 name 和 description frontmatter', badFrontmatter.join(', '))

  // Guard non-artifact own skill docs against context bloat (per blind ablation findings)
  const bloated = docs
    .filter((file) => !file.startsWith('resources/skills/artifact/'))
    .map((file) => ({ file, bytes: Buffer.byteLength(readFileSync(file, 'utf8'), 'utf8') }))
    .filter(({ bytes }) => bytes > MAX_OWN_SKILL_DOC_BYTES)
  ok(bloated.length === 0, `非 artifact 自有技能单文档均在 ${MAX_OWN_SKILL_DOC_BYTES} 字节精简上限内`, bloated.map((b) => `${b.file}:${b.bytes}B`).join(', '))

  // Retired files proven harmful or zero-read in ablation must not reappear or be referenced
  const retiredPresent = docs.filter((file) => RETIRED_SKILL_DOCS.some((name) => file.endsWith(`/${name}`)))
  ok(retiredPresent.length === 0, '经消融淘汰的冗余技能附件未回流', retiredPresent.join(', '))
  const staleRefs = []
  for (const file of docs) {
    const text = readFileSync(file, 'utf8')
    for (const retired of RETIRED_SKILL_DOCS) {
      if (text.includes(retired)) staleRefs.push(`${file} -> ${retired}`)
    }
  }
  ok(staleRefs.length === 0, '自有技能中无指向已淘汰附件的死引用', staleRefs.join(', '))

  // Validate every visual data block example in visual-answer/SKILL.md against real parseVisualBlock
  const visualDoc = readFileSync('resources/skills/visual-answer/SKILL.md', 'utf8')
  const visualFences = extractFences(visualDoc).filter((f) => visual.VISUAL_DATA_LANGS.includes(f.lang))
  const visualFailures = []
  for (const [idx, fence] of visualFences.entries()) {
    const parsed = visual.parseVisualBlock(fence.lang, fence.body)
    if (!parsed.ok) visualFailures.push(`#${idx + 1} ${fence.lang}: ${parsed.error}`)
  }
  const coveredLangs = new Set(visualFences.map((f) => f.lang))
  const missingLangs = visual.VISUAL_DATA_LANGS.filter((lang) => !coveredLangs.has(lang))
  ok(missingLangs.length === 0, 'visual-answer 技能覆盖全部 6 种结构化数据块示例', missingLangs.join(', '))
  ok(visualFailures.length === 0, 'visual-answer 技能内所有 JSON 块示例均通过真实 parseVisualBlock 解析', visualFailures.join('; '))

  // Validate every full workflow example in subagent/workflow.md against real checkWorkflowScript
  const wfDoc = readFileSync('resources/skills/subagent/workflow.md', 'utf8')
  const wfFences = extractFences(wfDoc).filter((f) => f.lang === 'js' && f.body.includes('export const meta'))
  const wfFailures = []
  for (const [idx, fence] of wfFences.entries()) {
    const checked = wfScript.checkWorkflowScript(fence.body)
    if (!checked.ok) wfFailures.push(`#${idx + 1}: ${checked.error}`)
  }
  ok(wfFences.length >= 1, 'workflow.md 中包含至少 1 个完整示例脚本', `count=${wfFences.length}`)
  ok(wfFailures.length === 0, 'workflow.md 内所有完整示例脚本均通过真实 checkWorkflowScript 校验', wfFailures.join('; '))

  // Validate every `yan <group>` command referenced across own skill docs exists in yan.mjs
  const knownGroups = parseYanGroups()
  ok(knownGroups.size >= 15, '从 yan.mjs 解析到足够多的 CLI 命令组', `groups=${knownGroups.size}`)
  const unknownCmds = []
  for (const file of docs) {
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/`yan ([a-z][a-z0-9-]*)\b/g)) {
      if (!knownGroups.has(m[1])) unknownCmds.push(`${file}: yan ${m[1]}`)
    }
  }
  ok(unknownCmds.length === 0, '所有自有技能引用的 yan <group> 命令均存在于 yan.mjs', unknownCmds.join('; '))
})
