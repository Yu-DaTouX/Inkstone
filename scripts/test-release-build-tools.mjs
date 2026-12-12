import './lib/test-isolate.mjs'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  await withTestDir('inkstone-build-tools-', async (root) => {
    const fixture = async (name, contents) => {
      const file = join(root, name)
      await mkdir(dirname(file), { recursive: true })
      if (contents === undefined) await copyFile(name, file)
      else await writeFile(file, contents, { mode: 0o644 })
    }
    const run = (entry, overrides) => spawnSync(process.execPath, [entry], {
      cwd: root, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root, ...overrides }
    })

    if (process.platform !== 'win32') {
      await fixture('mobile/scripts/build-apk.mjs')
      await fixture('mobile/scripts/sync-brand.mjs', '')
      await fixture('mobile/scripts/sync-terminal.mjs', '')
      await fixture('mobile/android/gradlew', 'printf "%s " "$@" > arguments\nexit 42\n')
      const probe = run('mobile/scripts/build-apk.mjs', {
        ANDROID_HOME: root, INKSTONE_PREBUILT_ASSETS: '1', INKSTONE_ALLOW_DEBUG_SIGNING: '1',
        INKSTONE_SIGNING: join(root, 'no-signing-config')
      })
      ok(probe.status !== 0 && probe.stderr.includes('42'), '无可执行位的 gradlew 夹具可启动；不触发真实构建', probe.stderr)
      ok((await readFile(join(root, 'mobile/android/arguments'), 'utf8')).trim() === 'assembleRelease --console=plain', '参数与工作目录正确')
    }

    for (const file of ['vendor-pi', 'lib/pi-runtime-location', 'lib/pi-upgrade-policy', 'lib/test-skip']) {
      await fixture('scripts/' + file + '.mjs')
    }
    await fixture('source/package.json', JSON.stringify({ version: '0.98.0', type: 'module' }))
    for (const pkg of ['typebox', 'undici', '@silvia-odwyer/photon-node', 'jiti']) {
      await fixture('source/node_modules/' + pkg + '/package.json', '{}')
    }
    await fixture('source/dist/bundle/cli.js', `
      import { writeFileSync } from 'node:fs'
      if (process.argv[2] === '--version') console.log('0.98.0')
      else if (process.argv[2] === '--mode') console.log(JSON.stringify({ type: 'response', success: true }))
      else if (process.argv[2] === '--export') writeFileSync(process.argv[4], 'demo')
      else process.exit(1)
    `)
    const runtime = join(root, 'resources', 'pi-runtime')
    const versions = join(runtime, 'versions')
    await fixture('resources/pi-runtime/versions/unrelated/keep.txt', 'keep')
    const generations = []
    for (let i = 0; i < 4; i++) {
      const result = run('scripts/vendor-pi.mjs', { YAN_PI_SRC: join(root, 'source') })
      ok(result.status === 0, '离线夹具通过运行时自检 ' + (i + 1), result.stderr)
      const manifest = JSON.parse(await readFile(join(runtime, 'current.json'), 'utf8'))
      generations.push(manifest.generation.split('/')[1])
    }
    const remaining = await readdir(versions)
    ok(remaining.length === 4 && generations.slice(-3).every((name) => remaining.includes(name)), '保留当前和最近两代，移除最旧一代')
    ok(remaining.includes('unrelated'), '不会清理非脚本生成的目录')
    ok(!(await readdir(root)).some((name) => name.startsWith('inkstone-runtime-check-')), '自检临时目录均清理')
  })
})
