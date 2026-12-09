import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { selectedPiRuntime } from './pi-runtime-location.mjs'
import { reportSkip } from './test-skip.mjs'

// 随包 pi 的压缩代码自 inkstone/compaction-gaps 起导出宿主消息规则；旧运行时或未 vendor 时返回 null 并记跳过。
export async function piCompactionRules(label, root = resolve(process.env.YAN_TEST_PI_RUNTIME_ROOT ?? 'resources/pi-runtime')) {
  let entry = null
  try {
    entry = join(selectedPiRuntime(root), 'dist', 'bundle', 'index.js')
  } catch {}
  if (!entry || !existsSync(entry)) {
    reportSkip(`${label}：缺少随包 pi 运行时 ${root}（先运行 npm run vendor:pi），跳过`)
    return null
  }
  const mod = await import(pathToFileURL(entry).href)
  if (typeof mod.classifyHostMessage !== 'function' || typeof mod.formatUserMessagesBlock !== 'function') {
    reportSkip(`${label}：随包 pi 运行时还没有导出 classifyHostMessage / formatUserMessagesBlock，跳过`)
    return null
  }
  return { classifyHostMessage: mod.classifyHostMessage, formatUserMessagesBlock: mod.formatUserMessagesBlock }
}
