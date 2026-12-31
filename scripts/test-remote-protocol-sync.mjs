import './lib/test-isolate.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'
import { checkModelDrift, renderKotlinProtocol } from './gen-remote-models.mjs'
import { PIXELS_OUT, renderPixelsKotlin } from './gen-pixel-kotlin.mjs'

await runSuite(import.meta.url, async (ok) => {
  const drift = checkModelDrift()
  ok(drift.length === 0, '安卓 Models.kt 与 remote-protocol.ts 映射字段保持一致', drift.join('; '))
  const generated = renderKotlinProtocol()
  const existing = readFileSync(resolve('android/app/src/main/java/com/yudatoux/yan/mobile/core/ProtocolGenerated.kt'), 'utf8')
  ok(existing === generated, 'ProtocolGenerated.kt 与 src/shared/remote-protocol.ts 同步')
  ok(readFileSync(PIXELS_OUT, 'utf8') === await renderPixelsKotlin(), 'PixelsGenerated.kt 与电脑端点阵图案同步', '重跑 node scripts/gen-pixel-kotlin.mjs')
})
