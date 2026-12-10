import { runSuite } from './lib/test-suite.mjs'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await withTestDir('inkstone-custom-provider-sync-', async (root) => {
    process.env.YAN_PI_DIR = join(root, 'pi-agent')
    const { listCustomProviders, saveCustomProvider, syncCustomProviderModels } = await compile('src/main/custom-providers.ts')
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
  })
})
