import './lib/test-isolate.mjs'
import { displayVersion } from '../src/shared/app-version.ts'
import { androidVersionCode, nextVersion } from './app-version.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { compareAppVersions } = await compile('src/shared/app-update.ts')
  const throws = (run) => { try { run(); return false } catch { return true } }

  ok(displayVersion('2026.101.1010') === 'V2026.01.01 1010' && displayVersion('2026.1231.2359') === 'V2026.12.31 2359', '日期版本按年月日加时分显示')
  ok(displayVersion('2027.101.5') === 'V2027.01.01 0005' && displayVersion('2027.101.0') === 'V2027.01.01 0000', '零点前后补足四位')
  ok(['0.20.7', '0.0.0-dev', '2026.101.1010-ci.3', ''].every((version) => displayVersion(version) === version), '旧版本号与测试版原样显示')

  const at = (...date) => new Date(...date)
  ok(nextVersion('0.20.7', at(2026, 0, 1, 10, 10)) === '2026.101.1010', '从 0.20.x 换到日期版本')
  ok(nextVersion('2026.1231.2359', at(2027, 0, 1, 0, 5)) === '2027.101.5', '跨年仍然更新')
  ok(throws(() => nextVersion('2026.101.1010', at(2026, 0, 1, 10, 10))) && throws(() => nextVersion('2026.102.900', at(2026, 0, 1, 23, 0))), '同一分钟或时钟倒退时拒绝')

  const order = ['0.20.7', '2026.101.5', '2026.101.1010', '2026.131.2359', '2026.201.0', '2026.1231.2359', '2027.101.0']
  ok(order.every((version, index) => index === 0 || compareAppVersions(version, order[index - 1]) > 0), '更新比较按时间先后，且都比 0.20.x 新')
  ok(order.slice(1).flatMap((version) => version.split('.')).every((part) => Number(part) <= 65535 && String(Number(part)) === part), '每段都是合法的版本数字')

  const codes = order.slice(1).map(androidVersionCode)
  ok(androidVersionCode('2026.101.1010') === 601011010 && codes[0] > 2007 && codes.every((code, index) => index === 0 || code > codes[index - 1]), '安卓 versionCode 递增，且大于已发布的 2007')
  ok(androidVersionCode('2040.1231.2359') <= 2_100_000_000 && throws(() => androidVersionCode('0.20.7')), '不超过安卓上限；旧版本号不猜')
})
