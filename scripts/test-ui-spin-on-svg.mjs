import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = new URL('../src/renderer/src/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))

const spinning = new Set()
for (const file of files.filter((path) => path.endsWith('.css'))) {
  for (const [, selector, body] of readFileSync(file, 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/animation:\s*ui-spin\b[^;]*\binfinite/.test(body)) continue
    for (const part of selector.split(',')) {
      const name = /\.([\w-]+)(?:\[[^\]]*\])?\s*$/.exec(part.trim())?.[1]
      if (name) spinning.add(name)
    }
  }
}
assert.ok(spinning.has('t3-thread-row__spin') && spinning.has('ui-spinner'), `没认出转圈的类名：${[...spinning]}`)

const offenders = []
for (const file of files.filter((path) => path.endsWith('.tsx') && !path.endsWith('.stories.tsx'))) {
  const text = readFileSync(file, 'utf8')
  const icons = new Set([...text.matchAll(/import \{([^}]*)\} from ['"][^'"]*\/icons['"]/g)].flatMap(([, names]) => names.split(',').map((name) => name.trim().split(/\s+as\s+/).pop())).filter(Boolean))
  for (const [, tag, attrs] of text.matchAll(/<(svg|[A-Z]\w*)\b((?:[^>{]|\{(?:[^{}]|\{[^{}]*\})*\})*)>/g)) {
    if (tag !== 'svg' && tag !== 'Icon' && !icons.has(tag)) continue
    for (const name of spinning) if (new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(attrs)) offenders.push(`${relative(root, file).replaceAll('\\', '/')} <${tag}> ${name}`)
  }
}
assert.deepEqual(offenders, [], `一直转的动画直接放在 svg 上会让界面逐帧重算，请放到外面包一层的元素上：${offenders.join('；')}`)
console.log(`转圈动画检查通过：${[...spinning].join('、')} 都没有直接放在图标上`)
