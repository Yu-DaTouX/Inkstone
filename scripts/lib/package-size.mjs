import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const MB = 1_000_000

// 都是解压后的大小，不含 Electron 本体（它随升级变，不归砚管）。确实要加东西时改这里，并在提交说明里写清涨了多少、为什么
export const PACKAGE_BUDGET = { resources: 125 * MB, fonts: 15.5 * MB, duplicate: 100_000 }

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (entry.isFile()) out.push({ path, size: statSync(path).size })
  }
  return out
}

const sum = (files) => files.reduce((total, file) => total + file.size, 0)
const mb = (bytes) => bytes === Infinity ? '不限' : `${(bytes / MB).toFixed(1)} MB`

function duplicates(files, minimum) {
  const bySize = Map.groupBy(files.filter((file) => file.size >= minimum), (file) => file.size)
  const byHash = [...bySize.values()].filter((group) => group.length > 1).flatMap((group) =>
    [...Map.groupBy(group, (file) => createHash('sha256').update(readFileSync(file.path)).digest('hex')).values()])
  return byHash.filter((group) => group.length > 1)
}

/** 手机网页版的样式表引用、但整个包里哪儿都没有的字体文件 */
export function missingWebFonts(resourcesDir) {
  const own = join(resourcesDir, 'remote-web', 'assets')
  if (!existsSync(own)) return []
  const shared = join(resourcesDir, 'app.asar.unpacked', 'out', 'renderer', 'assets')
  const wanted = new Set(readdirSync(own).filter((name) => name.endsWith('.css'))
    .flatMap((name) => [...readFileSync(join(own, name), 'utf8').matchAll(/([\w.-]+\.woff2)/g)].map((match) => match[1])))
  return [...wanted].filter((name) => !existsSync(join(own, name)) && !existsSync(join(shared, name)))
}

export function checkPackage(appDir, { languages, resourcesDir = join(appDir, 'resources'), budget = PACKAGE_BUDGET }) {
  const files = walk(appDir)
  const inside = files.filter((file) => file.path.startsWith(resourcesDir))
  const fonts = inside.filter((file) => /\.(woff2?|ttf|otf)$/.test(file.path))
  const localesDir = join(appDir, 'locales')
  const extraLocales = existsSync(localesDir) ? readdirSync(localesDir).filter((name) => name.endsWith('.pak') && !languages.includes(name.slice(0, -4))) : []
  const broken = missingWebFonts(resourcesDir).map((name) => `手机网页版要用的字体没有进包：${name}`)
  const oversized = [
    ...(extraLocales.length ? [`多了 ${extraLocales.length} 个用不到的界面语言包：${extraLocales.slice(0, 5).join('、')}`] : []),
    ...(sum(fonts) > budget.fonts ? [`字体共 ${mb(sum(fonts))}，上限 ${mb(budget.fonts)}`] : []),
    ...(sum(inside) > budget.resources ? [`资源共 ${mb(sum(inside))}，上限 ${mb(budget.resources)}`] : []),
    ...duplicates(files, budget.duplicate).map((group) => `同一个文件装了 ${group.length} 份，每份 ${mb(group[0].size)}：${group.map((file) => relative(appDir, file.path).replaceAll('\\', '/')).join('，')}`)
  ]
  return { broken, oversized, summary: `安装后共 ${mb(sum(files))}，其中资源 ${mb(sum(inside))}（上限 ${mb(budget.resources)}），字体 ${mb(sum(fonts))}（上限 ${mb(budget.fonts)}）` }
}
