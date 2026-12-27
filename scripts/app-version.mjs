// 版本号按本机时间取：内部 2026.101.1010（年.月日.时分），界面显示 V2026.01.01 1010。
// 用法：node scripts/app-version.mjs next          下一个版本号，给 npm version 用
//       node scripts/app-version.mjs title         当前版本的显示写法，给发布页标题用
//       node scripts/app-version.mjs android-code  当前版本的安卓 versionCode
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { displayVersion } from '../src/shared/app-version.ts'

const parts = (version) => version.split('.').map(Number)

export function nextVersion(current, now = new Date()) {
  const next = [now.getFullYear(), (now.getMonth() + 1) * 100 + now.getDate(), now.getHours() * 100 + now.getMinutes()]
  const old = parts(current)
  const at = next.findIndex((value, index) => value !== old[index])
  if (at < 0 || next[at] < old[at]) throw new Error(`按现在时间得到的 ${next.join('.')} 不比当前版本 ${current} 新：检查电脑时间，或过一分钟再试`)
  return next.join('.')
}

// 安卓上限 2100000000，放不下完整年份，所以从 2020 年数起
export function androidVersionCode(version) {
  const [year, day, time] = parts(version)
  if (year < 2026) throw new Error(`${version} 不是日期版本，versionCode 需手动指定`)
  return (year - 2020) * 1e8 + day * 1e4 + time
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const commands = { next: () => nextVersion(version), title: () => displayVersion(version), 'android-code': () => androidVersionCode(version) }
  const command = commands[process.argv[2]]
  if (!command) throw new Error(`用法：node scripts/app-version.mjs ${Object.keys(commands).join('|')}`)
  console.log(command())
}
