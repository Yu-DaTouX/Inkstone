import { execFileSync, spawnSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import { importTestOutput } from './test-bundle.mjs'
import { reportSkip } from './test-skip.mjs'

const git = { windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }
const root = process.env.YAN_DATA_DIR
const base = 'a049e3951680ae4b7040b93d7307d987d62a67c3'
let n = 0
export function load(path, revision) {
  const ref = revision === true ? base : revision
  if (ref && spawnSync('git', ['cat-file', '-e', ref + '^{commit}'], git).status !== 0) {
    reportSkip('本地缺少跨版本备份测试提交 ' + ref)
    process.exit(0)
  }
  return importTestOutput({
    entryPoints: [resolve('src/main/' + path + '.ts')], outfile: join(root, 'mod-' + n++ + '.mjs'),
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" },
    plugins: ref ? [{ name: 'legacy', setup(build) {
      build.onLoad({ filter: /\.ts$/ }, ({ path }) => {
        const file = relative(process.cwd(), path).replaceAll('\\', '/')
        if (file.startsWith('src/')) return { loader: 'ts', contents: execFileSync('git', ['show', ref + ':' + file], git) }
      })
    } }] : []
  })
}
