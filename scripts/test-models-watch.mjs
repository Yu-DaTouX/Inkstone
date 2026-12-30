import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'

import { dirname, join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

await runSuite(import.meta.url, async (ok, compile) => {
  const { watchModelsFile, noteModelsWritten } = await compile('src/main/models-watch.ts')

  const makeFake = (initial) => {
    const state = { text: initial, listener: null, errorCb: null, closed: 0, opens: 0 }
    const opts = {
      file: join('X:', 'agent', 'models.json'),
      debounceMs: 20,
      retryMs: 20,
      read: async () => state.text,
      watch: (_dir, listener) => {
        state.opens++
        state.listener = listener
        return { close: () => { state.closed++ }, on: (_event, cb) => { state.errorCb = cb } }
      }
    }
    return { state, opts }
  }

  {
    const { state, opts } = makeFake('{"providers":{}}')
    let changes = 0
    const watcher = watchModelsFile({ ...opts, onChange: () => { changes++ } })
    await sleep(30)
    ok(changes === 0, '启动时的现有内容只作基线，不触发刷新')
    state.text = '{"providers":{"a":{}}}'
    state.listener('change', 'models.json')
    state.listener('rename', 'models.json')
    state.listener('change', 'models.json')
    await sleep(80)
    ok(changes === 1, '连续多次事件防抖后只刷新一次', String(changes))
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 1, '内容没变的事件不触发刷新')
    state.listener('change', 'other.json')
    state.listener('change', 'models.json.bak-yan-auto-1')
    state.text = '{"providers":{"b":{}}}'
    await sleep(60)
    ok(changes === 1, '同目录其他文件的事件被忽略')
    state.listener('rename', null)
    await sleep(60)
    ok(changes === 2, '文件名缺失的事件也会检查内容')
    state.text = '{"providers":'
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 2, '写到一半的非法 JSON 不触发刷新')
    state.text = '{"providers":{"c":{}}}'
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 3, '修好后的合法内容触发刷新')
    noteModelsWritten('{"providers":{"mine":{}}}\n')
    state.text = '{"providers":{"mine":{}}}\n'
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 3, '砚自己保存的内容不会再触发一次刷新')
    watcher.close()
    state.text = '{"providers":{"d":{}}}'
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 3 && state.closed === 1, '关闭后不再刷新并释放监听')
  }

  {
    const { state, opts } = makeFake('{"a":1}')
    let changes = 0
    const watcher = watchModelsFile({ ...opts, onChange: () => { changes++ } })
    await sleep(30)
    state.text = null
    state.listener('rename', 'models.json')
    await sleep(25)
    state.text = '{"a":2}'
    await sleep(60)
    ok(changes === 1, '先删除再写入（编辑器改名保存）的短暂缺失期容忍，只刷新一次', String(changes))
    state.text = null
    state.listener('rename', 'models.json')
    await sleep(100)
    ok(changes === 2, '文件确实被删除时刷新')
    watcher.close()
  }

  {
    const { state, opts } = makeFake('{}')
    let changes = 0
    const watcher = watchModelsFile({ ...opts, onChange: () => { changes++ } })
    await sleep(20)
    state.errorCb()
    await sleep(60)
    ok(state.opens === 2 && state.closed === 1, '监听出错后关闭旧句柄并重新建立')
    state.text = '{"x":1}'
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 1, '重建后的监听仍然有效')
    watcher.close()
  }

  {
    const { state, opts } = makeFake('{"providers":{}}')
    let changes = 0
    const watcher = watchModelsFile({ ...opts, onChange: () => { changes++ } })
    await sleep(30)
    state.errorCb()
    state.text = '{"providers":{"gap":{}}}'
    await sleep(90)
    ok(changes === 1, '监听出错后空窗期的外部修改在重开成功时被补查一次', String(changes))
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 1, '补查过之后同样内容不再重复触发', String(changes))
    state.text = '{"providers":{"gap":{},"next":{}}}'
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 2, '补查不影响重开后的正常监听', String(changes))
    watcher.close()
  }

  {
    const { state, opts } = makeFake(null)
    let changes = 0
    let opens = 0
    const errors = []
    const watcher = watchModelsFile({
      ...opts,
      onChange: () => { changes++ },
      onError: (error) => { errors.push(error) },
      watch: (_dir, listener) => {
        opens++
        state.listener = listener
        if (opens <= 2) throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
        return { close: () => { state.closed++ }, on: (_event, cb) => { state.errorCb = cb } }
      }
    })
    await sleep(30)
    ok(changes === 0 && errors.length === 0, '首启时目录不存在是正常状态，不上报错误', `opens=${opens} errors=${errors.length}`)
    state.text = '{"providers":{"late":{}}}'
    await sleep(90)
    ok(changes === 1 && opens >= 3, '目录稍后才出现时，期间写入的内容补查一次并触发刷新', `changes=${changes} opens=${opens}`)
    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes === 1, '补查只触发一次，不重复', String(changes))
    watcher.close()
  }

  {
    const { state, opts } = makeFake('{"providers":{}}')
    let changes = 0
    const watcher = watchModelsFile({ ...opts, onChange: () => { changes++ } })
    await sleep(30)
    state.errorCb()
    await sleep(90)
    ok(changes === 0 && state.opens === 2, '重开后内容没变时不误触发', `changes=${changes} opens=${state.opens}`)
    const opensBefore = state.opens
    state.errorCb()
    watcher.close()
    await sleep(90)
    ok(changes === 0 && state.opens === opensBefore, '关闭后不再重开，也不残留补查定时器', `changes=${changes} opens=${state.opens}`)
  }

  {
    await withTestDir('inkstone-models-watch-', async (dir) => {
      const file = join(dir, 'models.json')
      await writeFile(file, '{"providers":{}}')
      let changes = 0
      const watcher = watchModelsFile({ file, debounceMs: 60, onChange: () => { changes++ } })
      await sleep(150)
      await writeFile(join(dir, 'models.json.tmp'), '{"providers":{"edited":{}}}')
      await rename(join(dir, 'models.json.tmp'), file)
      await sleep(600)
      ok(changes === 1, '真实文件系统：改名覆盖写入被监听到', String(changes))
      await writeFile(file, '{"providers":{"edited":{},"more":{}}}')
      await sleep(600)
      ok(changes === 2, '真实文件系统：原地写入被监听到', String(changes))
      watcher.close()
    })
  }

  {
    let attempts = 0
    const { opts } = makeFake('{"providers":{}}')
    const errors = []
    let changes = 0
    const watcher = watchModelsFile({
      ...opts,
      retryMs: 15,
      watch: () => {
        attempts++
        if (attempts <= 4) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
        return { close() {}, on() {} }
      },
      onChange: () => { changes++ },
      onError: (error) => { errors.push(error) }
    })
    await sleep(200)
    ok(attempts >= 5 && errors.length === 1, '打开失败时持续重试，但错误只上报一次', `attempts=${attempts} errors=${errors.length}`)
    watcher.close()

    let missing = 0
    const missingErrors = []
    const absent = watchModelsFile({
      ...opts,
      retryMs: 15,
      watch: () => { missing++; throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }) },
      onChange: () => { changes++ },
      onError: (error) => { missingErrors.push(error) }
    })
    await sleep(150)
    ok(missing >= 4 && missingErrors.length === 0, 'ENOENT（目录还没建出来）不算错误，不上报', `attempts=${missing} errors=${missingErrors.length}`)
    absent.close()

    let flips = 0
    const reopened = watchModelsFile({
      ...opts,
      retryMs: 15,
      watch: () => {
        flips++
        if (flips === 1 || flips === 3) throw new Error(`open failure ${flips}`)
        if (flips === 2) return { close() {}, on: (_event, cb) => { setTimeout(cb, 5) } }
        return { close() {}, on() {} }
      },
      onError: (error) => { errors.push(error) }
    })
    await sleep(200)
    ok(errors.length === 3 && String(errors[1].message).includes('open failure 1') && String(errors[2].message).includes('open failure 3'), '建立成功后再失败会重新上报一次', errors.map((error) => error.message).join('|'))
    reopened.close()
  }

  {
    const { MODELS_FILE, saveCustomProvider, watchModelsFile: watchShared } = await compile(null, {
      stdin: { contents: "export { MODELS_FILE, saveCustomProvider } from './src/main/custom-providers'\nexport { watchModelsFile } from './src/main/models-watch'", resolveDir: process.cwd(), loader: 'ts' },
      plugins: [testModulePlugin('atomic-write-stub', {
        namespace: "atomic-stub",
        imports: [[/^\.\/atomic-write$/, 'atomic']],
        load: () => ({
            loader: 'js',
            resolveDir: process.cwd(),
            contents: "export { atomicWriteFileSync } from './src/main/atomic-write.ts'\nimport { writeFile } from 'node:fs/promises'\nexport const atomicWriteFile = async (file, text) => { if (globalThis.__failModelsWrite) throw new Error('disk full'); await writeFile(file, text) }"
          })
      })]
    })
    await mkdir(dirname(MODELS_FILE), { recursive: true })
    const original = JSON.stringify({ providers: {} }, null, 2) + '\n'
    await writeFile(MODELS_FILE, original)
    let listener = null
    let changes = 0
    const watcher = watchShared({
      file: MODELS_FILE,
      debounceMs: 20,
      watch: (_dir, fn) => {
        listener = fn
        return { close() {}, on() {} }
      },
      onChange: () => { changes++ }
    })
    await sleep(50)
    const input = { id: 'yan-note', api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'm-1' }], apiKey: 'sk-note' }
    globalThis.__failModelsWrite = true
    const failed = await saveCustomProvider(input).catch((error) => ({ ok: false, error }))
    globalThis.__failModelsWrite = false
    listener('change', 'models.json')
    await sleep(120)
    ok(!failed.ok && (await readFile(MODELS_FILE, 'utf8')) === original && changes === 0, '写入失败时不更新已记录的摘要：磁盘没变，也不会被当成外部修改', `changes=${changes}`)
    const saved = await saveCustomProvider(input)
    listener('change', 'models.json')
    await sleep(120)
    ok(saved.ok && (await readFile(MODELS_FILE, 'utf8')).includes('yan-note') && changes === 0, '写入成功后记下摘要：砚自己的写入不会触发重启', `changes=${changes}`)
    await writeFile(MODELS_FILE, original)
    listener('change', 'models.json')
    await sleep(120)
    ok(changes === 1, '之后的外部修改仍然被监听到', `changes=${changes}`)
    watcher.close()
  }

  {
    const source = await readFile('src/main/index.ts', 'utf8')
    const whenReady = source.slice(source.indexOf('app.whenReady()'))
    const watchAt = whenReady.indexOf('watchModelsFile(')
    const startAt = whenReady.indexOf('startAgent(restore')
    ok(watchAt > 0 && startAt > 0 && watchAt < startAt, '启动时先建立 models.json 监听，再启动 agent')
  }
})
