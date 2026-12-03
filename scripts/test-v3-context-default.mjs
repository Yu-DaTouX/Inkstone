import './lib/test-isolate.mjs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url))
const load = async (code) => import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)

let passed = 0
let failed = 0
function ok(condition, label, detail) {
  if (condition) {
    passed++
  } else {
    failed++
    console.error(`FAIL ${label}${detail === undefined ? '' : ` ${detail}`}`)
  }
}

const limitsSource = await readFile(here('../src/shared/context-limits.ts'), 'utf8')
const { code: limitsCode } = await transform(limitsSource, { loader: 'ts', format: 'esm' })
const limits = await load(limitsCode)

const {
  DEFAULT_AUTO_COMPACT_TOKENS,
  AUTO_COMPACT_STEPS,
  pickTokenStep,
  autoCompactAt
} = limits

ok(DEFAULT_AUTO_COMPACT_TOKENS === 400_000, 'shared 自动压缩缺省为 400k', String(DEFAULT_AUTO_COMPACT_TOKENS))
ok(
  JSON.stringify([...AUTO_COMPACT_STEPS]) === JSON.stringify([100_000, 250_000, 300_000, 400_000, 600_000, 800_000]),
  '自动压缩档位未变'
)
ok(
  pickTokenStep(DEFAULT_AUTO_COMPACT_TOKENS, AUTO_COMPACT_STEPS, DEFAULT_AUTO_COMPACT_TOKENS) === undefined,
  '等于缺省值的档位不写入设置（UI 依赖 shared 缺省自动跟随）'
)
ok(
  pickTokenStep(250_000, AUTO_COMPACT_STEPS, DEFAULT_AUTO_COMPACT_TOKENS) === 250_000,
  '显式 250k 不再被当成缺省抹掉'
)

ok(autoCompactAt(400_000, 1_050_000) === 400_000, '大窗口不提前，按缺省 400k')
ok(autoCompactAt(400_000, 300_000) === 270_000, '小窗口压缩线按 90% 提前')
ok(autoCompactAt(400_000, 272_000) === 244_800, 'Codex 272K 窗口压到约 245K')
ok(autoCompactAt(400_000, 0) === 400_000, '窗口未知时用设置值')

console.log(JSON.stringify({ passed, failed }))
if (failed) process.exitCode = 1
