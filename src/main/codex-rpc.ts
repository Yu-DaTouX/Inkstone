import type { RpcResponse } from '../shared/ipc'
import { CODEX, codexNumber, nativeModelLabel, nativeProvider } from '../shared/codex-provider'
import { pick } from '../shared/ui-lang'
import { boundCodex } from './codex-bindings'
import { codexAccess, codexInstances, listCodexAccounts } from './codex-accounts'

type Payload = Record<string, unknown>
type Send = (payload: Payload) => Promise<RpcResponse>
const sends = new Set(['prompt', 'steer', 'follow_up', 'compact', 'resume', 'retry', 'continue', 'navigate_tree'])
const READ_RETRY_MS = 200
const missing = (): string => pick('此会话的 ChatGPT 账号不可用，请重新登录或在模型选择器中重选账号。', 'Sign in again or select a ChatGPT account in the model picker.')

// One instance per child. Only main sessions write the binding index; jobs use their own model label.
export class CodexRpc {
  private session = ''
  private supported = false
  private binding?: string
  private defaultSlot?: string
  get hasInstances(): boolean { return !!(this.binding || this.defaultSlot) }
  private inherit?: string
  private model?: string
  private blocked = false
  // 绑定没读出来（可能只是一次读写故障）：下次取状态或发送前重读，不把会话一直锁住。
  private unread = false
  private changing = false
  private epoch = 0
  readonly args: string[]

  constructor(args: string[], private readonly persistent: boolean) {
    this.args = args.map((arg, index) => {
      if (args[index - 1] !== '--model') return arg
      const provider = arg.split('/')[0]
      if (codexNumber(provider)) this.binding = provider
      return nativeModelLabel(arg)
    })
  }

  get explicit(): boolean { return !!this.binding }

  async grant(event: Payload): Promise<string | undefined> {
    if (!this.supported || !this.session || this.session !== event.sessionId || this.blocked || this.changing) return
    const epoch = this.epoch
    const provider = this.binding ?? this.defaultSlot ?? CODEX
    const auth = await codexAccess(provider)
    if (this.persistent && (await boundCodex(this.session)) !== this.binding) return
    return !this.changing && this.epoch === epoch ? auth?.access : undefined
  }

  private async catalog() {
    const slots = await codexInstances()
    const active = (await listCodexAccounts()).find((a) => a.active)
    const instances = [...slots].map(([provider, key]) => ({ provider, accountDefault: active?.key === key }))
    return { slots, active, instances, primary: instances.find((s) => s.accountDefault)?.provider }
  }

  private async restore(state: Payload): Promise<void> {
    const id = typeof state.sessionId === 'string' ? state.sessionId : ''
    const model = state.model as Payload | undefined
    this.supported = state.hostCodex === true
    if (id && (this.session !== id || (this.unread && !this.changing))) {
      const epoch = ++this.epoch
      this.session = id
      this.unread = false
      if (this.persistent) {
        this.blocked = true
        for (let attempt = 0; this.blocked; attempt++) {
          try {
            const saved = await boundCodex(id)
            const primary = this.supported ? (await this.catalog()).primary : undefined
            if (epoch !== this.epoch) return
            this.defaultSlot = primary
            this.binding = saved ?? this.inherit ?? (model?.provider === CODEX ? primary : undefined)
            if (!saved && this.binding) await codexInstances({ sessionId: id, provider: this.binding, onlyIfUnbound: true })
            if (epoch !== this.epoch) return
            this.blocked = false
            this.inherit = undefined
          } catch { // A damaged index must never be interpreted as an unbound session.
            if (epoch !== this.epoch) return
            // 这次状态里的账号读不到会被当成换了服务商，进而取消额度等待，所以先就地重试一次。
            if (attempt) { this.unread = true; break }
            await new Promise(resolve => setTimeout(resolve, READ_RETRY_MS))
            if (epoch !== this.epoch) return
          }
        }
      }
    }
    this.model = typeof model?.provider === 'string' ? model.provider : undefined
    if (model && this.model === CODEX) model.provider = this.binding ?? this.defaultSlot ?? CODEX
  }

  private async select(payload: Payload, send: Send): Promise<RpcResponse> {
    const initial = this.epoch
    const provider = String(payload.provider)
    const target = codexNumber(provider) ? provider
      : provider === CODEX && this.supported ? (await this.catalog()).primary : undefined
    const fail = (): RpcResponse => ({ type: 'response', command: 'set_model', success: false, error: missing() })
    if (provider === CODEX && this.supported && !target) return fail()
    if (initial !== this.epoch || this.changing || (target && (!this.supported || !this.session))) return fail()
    if (!target && !this.binding && !this.blocked) {
      const result = await send(payload)
      if (result.success && initial === this.epoch) this.model = provider
      return result
    }
    this.changing = true
    const epoch = ++this.epoch
    const sessionId = this.session
    try {
      if (target && !(await codexAccess(target).catch(() => undefined))) return fail()
      if (epoch !== this.epoch) return fail()
      const result = await send({ ...payload, provider: nativeProvider(provider) })
      if (!result.success) return result
      if (epoch !== this.epoch) return fail()
      const bound = !!target && !!this.binding && !this.blocked
      this.blocked = true
      if (this.persistent) await codexInstances({ sessionId, provider: target }).catch((error) => {
        // 本来就绑着账号：按磁盘上的绑定继续；没绑过的仍要用户重选，不猜账号。
        if (epoch === this.epoch) this.unread = bound
        throw error
      })
      if (epoch !== this.epoch) return fail()
      this.unread = false
      this.binding = target
      this.model = nativeProvider(provider)
      this.blocked = false
      return result
    } finally { this.changing = false }
  }

  async command(type: string, payload: Payload, send: Send): Promise<RpcResponse> {
    if (type === 'set_model') return this.select(payload, send)
    if (this.unread && !this.changing && sends.has(type)) {
      await this.restore({ sessionId: this.session, hostCodex: this.supported, model: { provider: this.model } })
    }
    const epoch = this.epoch
    if (sends.has(type) && (this.binding || this.blocked || (this.defaultSlot && this.model === CODEX))) {
      if (this.blocked || this.changing || !this.supported || this.model !== CODEX ||
        !(await codexAccess(this.binding ?? this.defaultSlot ?? CODEX).catch(() => undefined)) ||
        (this.persistent && (await boundCodex(this.session).catch(() => null)) !== this.binding) || epoch !== this.epoch) {
        return { type: 'response', command: type, success: false, error: missing() }
      }
    }
    const result = await send(payload)
    if (!result.success) return result
    const data = result.data as Payload | undefined
    if (type === 'get_state' && data) {
      if (epoch !== this.epoch && data.sessionId !== this.session) return { type: 'response', command: type, success: false, error: missing() }
      await this.restore(data)
    }
    if (['fork', 'clone', 'new_session', 'switch_session'].includes(type) && !data?.cancelled) {
      this.inherit = type === 'fork' || type === 'clone' ? this.binding : undefined
      this.epoch++
    }
    if (type === 'get_available_models' && this.supported && Array.isArray(data?.models)) {
      const { slots, active, instances } = await this.catalog()
      const multi = slots.size > 1
      data.models = (data.models as Payload[]).flatMap((model) => {
        if (model.provider !== CODEX) return [model]
        if (!slots.size) return []
        if (!multi && active && !slots.has(this.binding ?? '')) return [model]
        return instances.map((slot) => ({ ...model, ...slot }))
      })
    }
    return result
  }
}
