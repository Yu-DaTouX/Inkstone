import { runSuite } from './lib/test-suite.mjs'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { withTestDir } from './lib/test-env.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await withTestDir('inkstone-custom-provider-sync-', async (root) => {
    process.env.YAN_PI_DIR = join(root, 'pi-agent')
    const { listCustomProviders, saveCustomProvider, syncCustomProviderModels, testCustomProviderBillable } = await compile('src/main/custom-providers.ts')
    const initial = { id: 'yan-sync-fixture', api: 'openai-completions', baseUrl: 'https://models.example.test/v1', models: [{ id: 'manual' }] }
    const originalFetch = globalThis.fetch
    const finishRefreshAfterSave = async (patch) => {
      ok((await saveCustomProvider(initial)).ok, '已写入测试用服务配置')
      const requested = Promise.withResolvers()
      const response = Promise.withResolvers()
      globalThis.fetch = async (url) => {
        requested.resolve(String(url))
        return response.promise
      }
      const syncing = syncCustomProviderModels(initial.id)
      let timeout
      try {
        const url = await Promise.race([requested.promise, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('fixture fetch did not start')), 2000) })])
        ok(url === `${initial.baseUrl}/models`, '刷新请求仍在等待本地夹具返回')
        ok((await saveCustomProvider({ ...initial, ...patch })).ok, '刷新未返回时并行保存配置成功')
        response.resolve(Response.json({ data: [{ id: 'discovered' }] }))
        return { result: await syncing, provider: (await listCustomProviders())[0] }
      } finally {
        clearTimeout(timeout)
        response.resolve(new Response(null, { status: 500 }))
        await syncing.catch(() => undefined)
        globalThis.fetch = originalFetch
      }
    }

    const changedUrl = await finishRefreshAfterSave({ baseUrl: 'https://new-models.example.test/v1' })
    ok(!changedUrl.result.ok && changedUrl.result.added.length === 0 && changedUrl.provider.baseUrl === 'https://new-models.example.test/v1' && changedUrl.provider.models.length === 1, '旧地址的结果不写入新地址', JSON.stringify(changedUrl))
    const changedApi = await finishRefreshAfterSave({ api: 'openai-responses' })
    ok(!changedApi.result.ok && changedApi.provider.api === 'openai-responses' && changedApi.provider.models.length === 1, '地址不变但协议变化时也丢弃旧刷新结果', JSON.stringify(changedApi))
    const editedModels = await finishRefreshAfterSave({ models: [{ id: 'manual' }, { id: 'added-locally' }] })
    ok(editedModels.result.ok && editedModels.provider.models.map(({ id }) => id).join(',') === 'manual,added-locally,discovered', '端点未变时仍基于最新的手动列表追加模型', JSON.stringify(editedModels))
    const fake = join(root, 'fake-pi.js')
    await writeFile(fake, "process.stdin.on('end', () => {}); process.stdin.resume(); console.log(process.env.ELECTRON_RUN_AS_NODE === '1' ? '收到' : 'no-flag')\n")
    const saved = await saveCustomProvider({ ...initial, models: [{ id: 'manual' }, { id: 'extra' }] })
    ok(saved.ok, '真实请求测试前先写入服务配置', JSON.stringify(saved))
    const billable = await testCustomProviderBillable({ id: initial.id, modelId: 'manual', piBin: fake })
    ok(billable.ok && billable.text === '收到', '真实请求经运行时启动 .js 入口并带 ELECTRON_RUN_AS_NODE', JSON.stringify(billable))
  })
})
