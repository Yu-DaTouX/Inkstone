import { runSuite } from './lib/test-suite.mjs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  const { validateCwd } = await compile('src/main/cwd-validation.ts')
  const root = await mkdtemp(join(tmpdir(), 'inkstone-cwd-validation-'))
  const dir = join(root, 'project')
  const file = join(root, 'file.txt')
  await mkdir(dir)
  await writeFile(file, 'x')
  try {
    {
      const empty = await validateCwd('')
      ok(empty.ok === false && empty.error === '工作目录不能为空', '空字符串 → 明确文案')
      const spaces = await validateCwd('   ')
      ok(spaces.ok === false && spaces.error === '工作目录不能为空', '纯空白 → 同样按空值处理')
      const undefinedValue = await validateCwd(undefined)
      ok(undefinedValue.ok === false && undefinedValue.error === '工作目录不能为空', 'undefined 不算合法输入')
      const number = await validateCwd(42)
      ok(number.ok === false && number.error === '工作目录不能为空', '非字符串不算合法输入')
      const nullValue = await validateCwd(null)
      ok(nullValue.ok === false && nullValue.error === '工作目录不能为空', 'null 不算合法输入')
    }

    {
      const notDir = await validateCwd(file)
      ok(notDir.ok === false && notDir.error === `工作目录不是文件夹：${file}`, '存在的文件 → 不是文件夹文案')
    }

    {
      const missing = join(root, 'nope')
      const gone = await validateCwd(missing)
      ok(gone.ok === false && gone.error === `工作目录不存在或不可访问：${missing}`, '不存在的路径 → 不存在文案')
    }

    {
      const good = await validateCwd(dir)
      ok(good.ok === true && good.cwd === resolve(dir), '正常文件夹 → ok 并返回绝对路径')
      const trimmed = await validateCwd(`  ${dir}  `)
      ok(trimmed.ok === true && trimmed.cwd === resolve(dir), '首尾空白被裁掉后再解析')
      const relative = await validateCwd('.')
      ok(relative.ok === true && relative.cwd === resolve('.'), '相对路径解析成绝对路径')
      ok(!('error' in good), '成功结果不带 error 字段')
    }

    {
      const failed = await validateCwd('')
      ok(!('cwd' in failed), '失败结果不带 cwd 字段')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
