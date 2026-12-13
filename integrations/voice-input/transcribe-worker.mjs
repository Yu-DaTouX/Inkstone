// 独立子进程里调用 transcribe.dll：原生库崩溃（如系统 VC++ 运行库过旧）只会带走这个进程，插件本身还在
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const runtime = process.env.YAN_TRANSCRIBE_RUNTIME ?? ''
let api = null
let model = null
let modelPath = ''

async function load(path) {
  api ??= await import(pathToFileURL(join(runtime, 'node_modules', 'transcribe-cpp', 'dist', 'index.js')).href)
  if (model && modelPath === path) return
  model?.dispose()
  model = null
  model = await api.TranscribeModel.load(path, { backend: 'cpu' })
  modelPath = path
}

const actions = {
  load: ({ path }) => load(path).then(() => ({ backend: model.backend, arch: model.arch })),
  transcribe: async ({ path, pcm, language }) => {
    await load(path)
    const languages = model.capabilities.languages ?? []
    const options = language && language !== 'auto' && languages.includes(language) ? { language } : {}
    const result = await model.transcribe(pcm, options)
    return { text: String(result.text ?? '').trim(), language: result.language ?? '' }
  }
}

process.on('message', (message) => {
  const action = actions[message?.type]
  if (!action) return
  Promise.resolve(action(message))
    .then(
      (value) => process.send?.({ id: message.id, ok: true, value }),
      (error) => process.send?.({ id: message.id, ok: false, error: String(error?.message ?? error) })
    )
})
process.on('disconnect', () => {
  model?.dispose()
  process.exit(0)
})
process.send?.({ ready: true })
