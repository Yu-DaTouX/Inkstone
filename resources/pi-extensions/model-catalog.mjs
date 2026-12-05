export function readModelCost(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  return { input: num(value.input), output: num(value.output), cacheRead: num(value.cacheRead), cacheWrite: num(value.cacheWrite) }
}

export function cleanModelCost(value) {
  const cost = readModelCost(value)
  return cost && (cost.input > 0 || cost.output > 0) ? cost : undefined
}

export function hasExecutablePrefix(value) {
  return value.trimStart().startsWith('!')
}

export function parseModelEntries(root) {
  const list = Array.isArray(root) ? root : Array.isArray(root?.data) ? root.data : Array.isArray(root?.models) ? root.models : []
  const out = []
  for (const entry of list) {
    if (typeof entry === 'object' && entry && Array.isArray(entry.supportedGenerationMethods) && !entry.supportedGenerationMethods.includes('generateContent')) continue
    const raw = typeof entry === 'string' ? entry : typeof entry?.id === 'string' ? entry.id : typeof entry?.name === 'string' ? entry.name : ''
    const id = raw.replace(/^models\//, '').trim()
    if (!id || hasExecutablePrefix(id) || out.some((m) => m.id === id)) continue
    const model = { id }
    if (typeof entry === 'object' && entry) {
      if (typeof entry.name === 'string' && entry.name.trim() && entry.name !== raw) model.name = entry.name.trim()
      if (typeof entry.display_name === 'string' && entry.display_name.trim()) model.name = entry.display_name.trim()
      const context = [entry.context_length, entry.context_window, entry.inputTokenLimit].find((v) => typeof v === 'number' && v > 0)
      if (typeof context === 'number') model.contextWindow = Math.round(context)
      if (Array.isArray(entry.supported_endpoints)) model.endpoints = entry.supported_endpoints.filter((p) => typeof p === 'string')
      if (Array.isArray(entry.supported_parameters)) {
        const params = entry.supported_parameters.filter((p) => typeof p === 'string')
        if (params.includes('reasoning') || params.includes('include_reasoning') || params.includes('reasoning_effort')) model.reasoning = true
      }
      if (entry.thinking === true) model.reasoning = true
      const modalities = entry.architecture?.input_modalities
      if (Array.isArray(modalities) && modalities.includes('image')) model.image = true
    }
    out.push(model)
  }
  return out
}

export function catalogKey(id) {
  return id.trim().toLowerCase().replace(/:free$/, '').replace(/^.*\//, '').replace(/\./g, '-')
}

const ENDPOINT_APIS = [
  ['/chat/completions', 'openai-completions'],
  ['/responses', 'openai-responses'],
  ['/messages', 'anthropic-messages']
]

function baseUrlForApi(baseUrl, from, to) {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  const anthropic = (api) => api === 'anthropic-messages'
  if (anthropic(to) && !anthropic(from)) return trimmed.replace(/\/v\d+$/, '')
  if (!anthropic(to) && anthropic(from) && !/\/v\d+$/.test(trimmed)) return `${trimmed}/v1`
  return trimmed
}

export function describeDiscoveredModels(found, provider, catalog) {
  return found.map((item) => {
    const model = { id: item.id }
    if (item.name) model.name = item.name
    let api = provider.api
    const endpoints = item.endpoints ?? []
    const native = ENDPOINT_APIS.find(([, id]) => id === provider.api)?.[0]
    if (endpoints.length && native && !endpoints.includes(native)) {
      const alternative = ENDPOINT_APIS.find(([path]) => endpoints.includes(path))
      if (alternative) {
        api = alternative[1]
        model.api = alternative[1]
        model.baseUrl = baseUrlForApi(provider.baseUrl, provider.api, alternative[1])
      }
    }
    const known = catalog[catalogKey(item.id)]
    const reasoning = item.reasoning ?? known?.reasoning
    if (reasoning) model.reasoning = true
    if (item.image || known?.input?.includes('image')) model.input = ['text', 'image']
    const contextWindow = item.contextWindow ?? known?.contextWindow
    if (contextWindow) model.contextWindow = contextWindow
    if (known?.maxTokens) model.maxTokens = contextWindow ? Math.min(known.maxTokens, contextWindow) : known.maxTokens
    if (reasoning && known?.thinkingLevelMap && known.api === api && api !== 'openai-completions') {
      model.thinkingLevelMap = { ...known.thinkingLevelMap }
    }
    const cost = cleanModelCost(known?.cost)
    if (cost) model.cost = cost
    return model
  })
}
