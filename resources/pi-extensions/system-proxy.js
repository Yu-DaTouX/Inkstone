import { createRequire } from 'node:module'

// Only origins travel over the private parent channel, never paths, headers or request bodies.
function proxyLookup() {
  let sequence = 0
  const pending = new Map()
  process.on('message', (/** @type {any} */ message) => {
    if (message?.type === 'pi-proxy') pending.get(message.id)?.(message.proxy)
  })
  process.on('disconnect', () => {
    for (const finish of pending.values()) finish(false)
  })
  process.channel?.unref()
  return (origin) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => finish(false), 10000)
    function finish(proxy) {
      if (!pending.delete(id)) return
      clearTimeout(timer)
      if (proxy === null || typeof proxy === 'string') resolve(proxy)
      else reject(new Error('System proxy lookup failed'))
    }
    pending.set(id, finish)
    if (!process.connected) return finish(false)
    process.send({ type: 'pi-proxy', id, origin }, (error) => { if (error) finish(false) })
  })
}

export default function systemProxy(pi) {
  if (!process.send) return
  pi.on('session_start', () => {
    // pi applies its own httpProxy setting to the environment before session_start.
    if (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy) return
    const { getGlobalDispatcher, setGlobalDispatcher, EnvHttpProxyAgent } = createRequire(process.argv[1])('undici')
    const current = getGlobalDispatcher()
    const installed = Symbol.for('inkstone.system-proxy')
    if (current[installed]) return
    const lookup = proxyLookup()
    const agents = new Map()
    function agentFor(proxy) {
      if (!agents.has(proxy)) {
        if (agents.size >= 8) {
          const oldest = agents.keys().next().value
          void agents.get(oldest).close().catch(() => {})
          agents.delete(oldest)
        }
        const agent = new EnvHttpProxyAgent({ httpProxy: proxy, httpsProxy: proxy, allowH2: false, proxyTunnel: true })
        agent.on('error', () => {})
        agents.set(proxy, agent)
      }
      return agents.get(proxy)
    }
    const routed = current.compose((direct) => (opts, handler) => {
      const origin = new URL(opts.origin).origin
      lookup(origin).then((proxy) => {
        if (proxy === null) direct(opts, handler)
        else agentFor(proxy).dispatch(opts, handler)
      }).catch((error) => handler.onResponseError(null, error))
      return true
    })
    routed[installed] = true
    setGlobalDispatcher(routed)
  })
}
