import './lib/test-isolate.mjs'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

await runSuite(import.meta.url, async (ok, compile) => {
  const { watchAuthFile, authProviderSet } = await compile('src/main/auth-watch.ts')
  const { coalesce } = await compile('src/renderer/src/lib/coalesce.ts')

  ok(authProviderSet('{"b":{},"a":{}}') === authProviderSet('{"a":{"x":1},"b":{}}'), 'provider 集合只看有哪些 provider，不看顺序和内容')
  ok(authProviderSet(null) === '' && authProviderSet('{oops') === '' && authProviderSet('[]') === '', '缺文件或内容无效时当作没有 provider')

  const makeFake = (initial) => {
    const state = { text: initial, listener: null }
    const opts = {
      file: join('X:', 'agent', 'auth.json'),
      debounceMs: 20,
      retryMs: 20,
      read: async () => state.text,
      watch: (_dir, listener) => {
        state.listener = listener
        return { close: () => {}, on: () => {} }
      }
    }
    return { state, opts }
  }

  {
    const { state, opts } = makeFake('{"anthropic":{"access":"t1"}}')
    const changes = []
    const watcher = watchAuthFile({ ...opts, onChange: (change) => changes.push(change) })
    await sleep(30)
    ok(changes.length === 0, '启动时的现有内容只作基线')

    state.text = '{"anthropic":{"access":"t2"}}'
    state.listener('change', 'auth.json')
    await sleep(60)
    ok(changes.length === 1 && changes[0].providersChanged === false, '别处换号或续期令牌：通知界面刷新，但不要求重启', JSON.stringify(changes))

    state.text = '{"anthropic":{"access":"t2"},"openrouter":{"key":"k"}}'
    state.listener('change', 'auth.json')
    await sleep(60)
    ok(changes.length === 2 && changes[1].providersChanged === true, '别处新增了 provider：要求重启以刷新模型列表')

    state.text = '{"openrouter":{"key":"k"}}'
    state.listener('rename', 'auth.json')
    await sleep(60)
    ok(changes.length === 3 && changes[2].providersChanged === true, '别处删掉了 provider：同样要求重启')

    state.listener('change', 'models.json')
    await sleep(60)
    ok(changes.length === 3, '同目录其他文件的事件被忽略')

    const mine = '{"openrouter":{"key":"k"},"xai":{"key":"x"}}\n'
    const noted = watcher.noteWritten(mine)
    state.text = mine
    state.listener('change', 'auth.json')
    await sleep(60)
    ok(noted.providersChanged === true && changes.length === 3, '砚自己写入时由调用方处理，监听不再重复触发')

    state.text = '{"openrouter":{"key":"k2"},"xai":{"key":"x"}}'
    state.listener('change', 'auth.json')
    await sleep(60)
    ok(changes.length === 4 && changes[3].providersChanged === false, '自己写入后基线已更新，随后只改内容不算增减 provider')
    watcher.close()
  }

  {
    const { watchModelsFile, noteModelsWritten } = await compile('src/main/models-watch.ts')
    const models = makeFake('{"providers":{}}')
    let modelChanges = 0
    const modelsWatcher = watchModelsFile({ ...models.opts, file: join('X:', 'agent', 'models.json'), onChange: () => { modelChanges++ } })
    const auth = makeFake('{}')
    const authWatcher = watchAuthFile({ ...auth.opts, onChange: () => {} })
    await sleep(30)
    noteModelsWritten('{"providers":{"mine":{}}}')
    models.state.text = '{"providers":{"mine":{}}}'
    models.state.listener('change', 'models.json')
    await sleep(60)
    ok(modelChanges === 0, '凭证监听不会顶掉 models.json 的“自己写入”登记')
    modelsWatcher.close()
    authWatcher.close()
  }

  {
    let runs = 0
    let gate = null
    const refresh = coalesce(async () => {
      runs++
      if (gate) await gate
    }, 10)
    await Promise.all([refresh(), refresh(), refresh()])
    ok(runs === 1, '同一时间窗内的多次刷新合成一次读取', String(runs))

    let open
    gate = new Promise((resolve) => { open = resolve })
    const first = refresh()
    await sleep(20)
    const second = refresh()
    const third = refresh()
    await sleep(20)
    ok(runs === 2, '读取进行中时不并发再读', String(runs))
    gate = null
    open()
    await Promise.all([first, second, third])
    ok(runs === 3, '进行中又被调用的，结束后补读一次，拿到最新数据', String(runs))

    let failures = 0
    const failing = coalesce(async () => { failures++; throw new Error('boom') }, 5)
    await failing()
    await failing()
    ok(failures === 2, '读取失败不会卡住后面的刷新')
  }
})
