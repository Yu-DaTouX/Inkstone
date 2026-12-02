import { runSuite } from './lib/test-suite.mjs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  const { createLaunchResources, YAN_THIN_EXTENSION_FILES, PROVIDER_EXTENSION_FILES, MODEL_CALL_PROVIDER_FILES } =
    await compile('src/main/launch-resources.ts')

  const root = await mkdtemp(join(tmpdir(), 'inkstone-launch-resources-'))
  const makeRoots = async (name) => {
    const base = join(root, name)
    const resourcesPath = join(base, 'resources')
    const appDir = join(base, 'app', 'out', 'main')
    const cwd = join(base, 'cwd')
    await mkdir(resourcesPath, { recursive: true })
    await mkdir(appDir, { recursive: true })
    await mkdir(cwd, { recursive: true })
    return { resourcesPath, appDir, cwd }
  }
  const makeSkill = async (rootDir, name) => {
    const dir = join(rootDir, name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), name)
    return join(dir, 'SKILL.md')
  }
  const makeFile = async (dir, name, content = name) => {
    await mkdir(dir, { recursive: true })
    const file = join(dir, name)
    await writeFile(file, content)
    return file
  }
  const lazy = (input, fallback) => typeof input === 'function' ? input : () => input ?? fallback
  const host = (roots, extra = {}) => createLaunchResources({
    appDir: roots.appDir,
    resourcesPath: roots.resourcesPath,
    cwd: () => roots.cwd,
    pluginExtensionPaths: lazy(extra.pluginExtensions, []),
    pluginSkillPaths: (extensionPaths) => typeof extra.pluginSkills === 'function' ? extra.pluginSkills(extensionPaths) : (extra.pluginSkills ?? []),
    isAgentContextExtension: extra.isAgentContextExtension ?? (() => true),
    ...(extra.now ? { now: extra.now } : {})
  })

  try {
    {
      const roots = await makeRoots('skill-order')
      const fromResources = await makeSkill(join(roots.resourcesPath, 'yan-skills'), 'a')
      await makeSkill(join(roots.appDir, '..', '..', 'resources', 'skills'), 'a')
      await makeSkill(join(roots.cwd, 'resources', 'skills'), 'a')
      const resources = host(roots)
      ok(resources.bundledSkillPaths().join(',') === fromResources, 'skills：process.resourcesPath 的 yan-skills 优先')

      await rm(join(roots.resourcesPath, 'yan-skills'), { recursive: true, force: true })
      const fromApp = resources.bundledSkillPaths()
      ok(fromApp.length === 1 && fromApp[0].includes(join('resources', 'skills', 'a', 'SKILL.md')) && fromApp[0].startsWith(join(roots.appDir, '..', '..')),
        'skills：没有 yan-skills 时退到 appDir/../../resources/skills')

      await rm(join(roots.appDir, '..', '..', 'resources', 'skills'), { recursive: true, force: true })
      const fromCwd = resources.bundledSkillPaths()
      ok(fromCwd.length === 1 && fromCwd[0] === join(roots.cwd, 'resources', 'skills', 'a', 'SKILL.md'),
        'skills：前两个都不存在时退到 cwd/resources/skills')

      await rm(join(roots.cwd, 'resources', 'skills'), { recursive: true, force: true })
      ok(resources.bundledSkillPaths().length === 0, 'skills：三个根都没找到 → 空数组')

      await mkdir(join(roots.cwd, 'resources', 'skills', '空目录'), { recursive: true })
      await makeSkill(join(roots.cwd, 'resources', 'skills'), 'b')
      const mixed = resources.bundledSkillPaths()
      ok(mixed.length === 1 && mixed[0].endsWith(join('b', 'SKILL.md')), 'skills：没有 SKILL.md 的目录不计入')
    }

    {
      const roots = await makeRoots('thin-order')
      const fromResources = await makeFile(join(roots.resourcesPath, 'yan-thin'), 'preamble.js')
      await makeFile(join(roots.appDir, '..', '..', 'resources', 'pi-extensions'), 'preamble.js')
      await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'preamble.js')
      const resources = host(roots)
      ok(resources.yanThinResourcePath('preamble.js') === fromResources, 'thin：process.resourcesPath 的 yan-thin 优先')
      await rm(fromResources, { force: true })
      ok(resources.yanThinResourcePath('preamble.js') === fromResources, 'thin：找到即缓存，文件消失后仍返回缓存值（不重新探测）')
      ok(resources.yanThinResourcePath('missing.js') === undefined, 'thin：找不到时不写缓存、返回 undefined')
    }

    {
      const roots = await makeRoots('thin-fallback')
      await makeFile(join(roots.appDir, '..', '..', 'resources', 'pi-extensions'), 'preamble.js')
      await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'preamble.js')
      const resources = host(roots)
      ok(resources.yanThinResourcePath('preamble.js') === join(roots.appDir, '..', '..', 'resources', 'pi-extensions', 'preamble.js'),
        'thin：没有 yan-thin 时用 appDir/../../resources/pi-extensions')
      await rm(join(roots.appDir, '..', '..', 'resources', 'pi-extensions'), { recursive: true, force: true })
      ok(host(roots).yanThinResourcePath('preamble.js') === join(roots.cwd, 'resources', 'pi-extensions', 'preamble.js'),
        'thin：再退到 cwd/resources/pi-extensions（新实例，避开旧缓存）')
    }

    {
      const roots = await makeRoots('extensions')
      await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'preamble.js')
      await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'question.js')
      const resources = host(roots)
      const extensions = resources.yanThinExtensions()
      ok(Object.keys(extensions).length === Object.keys(YAN_THIN_EXTENSION_FILES).length, 'yanThinExtensions 覆盖清单里每个键')
      ok(extensions.preambleExtension === join(roots.cwd, 'resources', 'pi-extensions', 'preamble.js'), 'preamble 解析到实际文件')
      ok(extensions.questionExtension === join(roots.cwd, 'resources', 'pi-extensions', 'question.js'), 'question 解析到实际文件')
      ok(extensions.dangerGuardExtension === undefined, '清单里缺文件时该键为 undefined（键仍在）')
      ok('dangerGuardExtension' in extensions, '缺文件也保留键位（调用点不用做存在判断）')
    }

    {
      const roots = await makeRoots('paths')
      const thin = await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'preamble.js')
      await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'danger-guard.js')
      const pluginExtension = await makeFile(join(roots.cwd, 'plugins'), 'plugin-ext.mjs')
      const resources = host(roots, {
        pluginExtensions: [pluginExtension],
        pluginSkills: (paths) => paths.map(() => join(roots.cwd, 'plugins', 'plugin-skill', 'SKILL.md')),
        isAgentContextExtension: (path) => !path.endsWith('danger-guard.js')
      })
      ok(resources.providerExtensionPaths().includes(pluginExtension), 'providerExtensionPaths 包含插件扩展')
      ok(MODEL_CALL_PROVIDER_FILES.length === 1 && MODEL_CALL_PROVIDER_FILES[0] === 'commandcode.js', '模型调用只注册 commandcode.js')
      ok(PROVIDER_EXTENSION_FILES.length === 1 && PROVIDER_EXTENSION_FILES[0] === 'commandcode.js', '共享 provider 清单仅剩 commandcode.js（协议改造已内建进 pi）')
      const filtered = resources.yanThinExtensionPaths()
      ok(filtered.includes(thin) && !filtered.some((path) => path.endsWith('danger-guard.js')),
        'yanThinExtensionPaths 按 isAgentContextExtension 过滤')
      ok(resources.yanThinExtensionPaths().includes(pluginExtension), '子代理扩展路径也含插件扩展')
    }

    {
      const roots = await makeRoots('cache')
      const thin = await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'commandcode.js')
      let pluginCalls = 0
      const resources = host(roots, {
        pluginExtensions: () => { pluginCalls += 1; return [] }
      })
      const first = resources.launchResources()
      const second = resources.launchResources()
      ok(pluginCalls === 1, '2 秒内重复调用只问一次插件扩展')
      ok(first === second, '2 秒内命中缓存返回同一对象')
      ok(first.providers[0] === thin, 'launchResources 的 providers 以 yan-thin 清单开头')

      resources.invalidate()
      const third = resources.launchResources()
      ok(pluginCalls === 2, 'invalidate 后重新计算')
      ok(third !== first && third.signature === first.signature, '重算结果对象不同但签名一致（文件没变）')
    }

    {
      const roots = await makeRoots('cache-window')
      await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'commandcode.js')
      let clock = 1_000
      let pluginCalls = 0
      const resources = host(roots, {
        now: () => clock,
        pluginExtensions: () => { pluginCalls += 1; return [] }
      })
      resources.launchResources()
      clock += 1_999
      resources.launchResources()
      ok(pluginCalls === 1, '1999ms 时仍命中缓存')
      clock += 1
      resources.launchResources()
      ok(pluginCalls === 2, '满 2000ms 后重新计算')
    }

    {
      const roots = await makeRoots('signature')
      const thin = await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'commandcode.js', 'v1')
      const resources = host(roots, { pluginExtensions: () => [] })
      const first = resources.launchResources()
      ok(first.signature === JSON.stringify([`${thin}@${(await import('node:fs')).statSync(thin).mtimeMs}`]),
        'signature 是 path@mtimeMs 的 JSON 数组')
      resources.invalidate()
      const same = resources.launchResources()
      ok(same.signature === first.signature, '文件没改时签名不变（不会误判需要重启实例）')

      await utimes(thin, new Date(1_700_000_000_000), new Date(1_700_000_000_000))
      resources.invalidate()
      const touched = resources.launchResources()
      ok(touched.signature !== first.signature, 'mtime 变化后签名随之变化')
      ok(touched.signature.includes('@1700000000000'), '签名里带新的 mtime')

      await rm(thin, { force: true })
      resources.invalidate()
      const missing = resources.launchResources()
      ok(missing.signature !== touched.signature, '文件消失后签名变化')
      ok(!missing.signature.includes('@'), '取不到 mtime 时退化为纯路径')
    }

    {
      const roots = await makeRoots('skill-signature')
      const skill = await makeSkill(join(roots.cwd, 'resources', 'skills'), 'demo')
      const resources = host(roots)
      const first = resources.launchResources()
      ok(first.skills.length === 1 && first.skills[0] === skill, 'skills 同时进 launchResources')
      ok(JSON.parse(first.signature).some((entry) => entry.startsWith(`${skill}@`)), 'skills 的 mtime 也计入 signature')
    }

    {
      const roots = await makeRoots('plugin-skill-input')
      await makeFile(join(roots.cwd, 'resources', 'pi-extensions'), 'commandcode.js')
      let received
      const resources = host(roots, {
        pluginExtensions: () => ['/plugins/ext.mjs'],
        pluginSkills: (paths) => { received = paths; return ['/plugins/skill/SKILL.md'] }
      })
      const result = resources.launchResources()
      ok(received.length === 1 && received[0] === '/plugins/ext.mjs', 'pluginSkillPaths 收到插件扩展列表')
      ok(result.skills.includes('/plugins/skill/SKILL.md'), '插件技能并入 skills')
      ok(result.providers.includes('/plugins/ext.mjs'), '插件扩展并入 providers')
    }

    {
      const resources = createLaunchResources({
        appDir: join(root, 'absolute-missing', 'out', 'main'),
        resourcesPath: undefined,
        cwd: () => join(root, 'absolute-missing', 'cwd'),
        pluginExtensionPaths: () => [],
        pluginSkillPaths: () => [],
        isAgentContextExtension: () => true
      })
      ok(resources.bundledSkillPaths().length === 0, 'resourcesPath 为空时跳过该根（不拼空串）')
      ok(resources.yanThinResourcePath('preamble.js') === undefined, 'resourcesPath 为空时也不会命中该项')
      ok(resources.yanThinExtensionPaths().length === 0, '没有可用扩展时返回空数组')
      ok(Array.isArray(resources.launchResources().providers), 'providers 始终是数组')
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
