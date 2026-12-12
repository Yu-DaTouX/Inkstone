import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const electron = testModulePlugin('trust-settings', {
    namespace: 'trust-settings', imports: [[/^electron$/, 'electron']],
    load: () => ({ contents: "export const app = { getLocale: () => 'zh-CN', getPath: () => process.env.YAN_DATA_DIR }" })
  })
  const settings = () => compile('src/main/settings.ts', { plugins: [electron] })
  const { trustStatus } = await compile('src/main/project-trust.ts', { plugins: [electron] })
  const { patchSettings } = await settings()
  const projects = ['enabled', 'disabled', 'ask', 'never', 'always'].map((id) => ({ id, cwd: join(process.env.YAN_DATA_DIR, id), name: id }))
  for (const project of projects) await mkdir(project.cwd, { recursive: true })
  const table = JSON.stringify({ [projects[0].cwd]: true, [projects[1].cwd]: false })
  const trustFile = join(process.env.YAN_PI_DIR, 'trust.json')
  await writeFile(trustFile, table)
  for (const [i, mode] of ['ask', 'never', 'always'].entries()) {
    await writeFile(join(process.env.YAN_PI_DIR, 'settings.json'), JSON.stringify({ defaultProjectTrust: mode }))
    const added = projects[i + 2]
    await patchSettings({ projects: projects.slice(0, i + 3), cwd: added.cwd })
    const reloaded = await (await settings()).getSettings()
    ok(reloaded.projects.some((entry) => entry.cwd === added.cwd), `${mode}：添加项目后可重新读取`)
    const status = await trustStatus(added.cwd)
    ok(status.entry === null && status.trusted === (mode === 'always'), `${mode}：未表态目录只遵循默认策略`)
    ok((await trustStatus(projects[0].cwd)).trusted && !(await trustStatus(projects[1].cwd)).trusted, `${mode}：保留已有明确决定`)
    ok(await readFile(trustFile, 'utf8') === table, `${mode}：列入项目不修改信任表`)
  }
  const startup = await readFile('src/main/index.ts', 'utf8')
  ok(!/\b(?:onProjectsAdded|trustProjectFolders)\b/.test(startup), '启动或添加项目时不安装旧版自动信任钩子')
})
