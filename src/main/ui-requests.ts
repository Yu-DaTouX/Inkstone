import { pick } from '../shared/ui-lang'
import type { ExtensionUiRequest, MainPush } from '../shared/ipc'
import { randomUUID } from 'node:crypto'
import { CapabilityCommandError } from './capability-server'
import { extendDeadline, UI_TIMEOUT_HARD } from '../shared/ui-timeout'

export type HostUiResponse = { value?: string; confirmed?: boolean; cancelled?: boolean }

type PendingHostUi = {
  resolve: (response: HostUiResponse) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
  hardTimer: ReturnType<typeof setTimeout>
  timeout: number
  deadline: number
  started: boolean
}

export function questionToolCallId(params: Record<string, unknown>): string | undefined {
  const id = params.toolCall && typeof params.toolCall === 'object' ? (params.toolCall as { id?: unknown }).id : undefined
  return typeof id === 'string' && id ? id.slice(0, 200) : undefined
}

export interface UiRequestsHost {
  push(msg: MainPush): void
  respondToPi(res: Record<string, unknown>): boolean | Promise<boolean> | undefined
}

export type UiAnswerResult = { ok: true } | { ok: false; code: 'not_pending' | 'pi_down' }

export type RemoteUiAnswerResult =
  | { ok: true }
  | { ok: false; code: 'question_not_pending' | 'sensitive_confirmation_requires_desktop' | 'pi_down' }

// 普通 answer 共用 value，不能证明用户点选了安装或永久信任。专用配对通道须先核对卡片摘要。
export function remoteNeedsDesktop(request: Pick<ExtensionUiRequest, 'method' | 'sensitive' | 'form' | 'packageConsentIds'>): boolean {
  if (request.packageConsentIds || request.form?.some((field) => field.kind === 'secret')) return true
  return request.sensitive === true && (request.method === 'input' || request.method === 'editor')
}

export class UiRequests {
  constructor(private readonly host: UiRequestsHost, private readonly piGraceMs = 1500) {}

  readonly seen = new Set<string>()
  readonly pending = new Set<string>()
  readonly payloads = new Map<string, ExtensionUiRequest>()
  private readonly pendingHostUi = new Map<string, PendingHostUi>()
  private readonly piExpiry = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly writing = new WeakSet<ExtensionUiRequest>()

  requestHostUi(request: {
    method: 'select' | 'input'
    title?: string
    message: string
    options?: string[]
    optionDetails?: import('../shared/question-form').QuestionFieldOption[]
    form?: import('../shared/question-form').QuestionField[]
    placeholder?: string
    purpose?: 'approval'
    nativeConfirmation?: ExtensionUiRequest['nativeConfirmation']
    packageConsentIds?: string[]
    sensitive?: boolean
    toolCallId?: string
    timeout: number
    signal?: AbortSignal
  }): Promise<HostUiResponse> {
    const id = `yan-question-${randomUUID()}`
    if (request.signal?.aborted) return Promise.resolve({ cancelled: true })
    return new Promise<HostUiResponse>((resolve, reject) => {
      const pending: PendingHostUi = {
        resolve,
        reject,
        timeout: request.timeout,
        deadline: request.packageConsentIds ? Date.now() + UI_TIMEOUT_HARD : 0,
        started: false,
        timer: null,
        hardTimer: setTimeout(() => this.expireHostUi(id), UI_TIMEOUT_HARD)
      }
      this.pendingHostUi.set(id, pending)
      this.seen.add(id)
      this.pending.add(id)
      const payload = {
        id,
        method: request.method,
        title: request.title,
        message: request.message,
        timeout: request.timeout,
        deadline: 0,
        ...(request.options ? { options: request.options } : {}),
        ...(request.optionDetails ? { optionDetails: request.optionDetails } : {}),
        ...(request.form ? { form: request.form } : {}),
        ...(request.placeholder ? { placeholder: request.placeholder } : {}),
        ...(request.purpose ? { purpose: request.purpose } : {}),
        ...(request.nativeConfirmation ? { nativeConfirmation: request.nativeConfirmation } : {}),
        ...(request.packageConsentIds ? { packageConsentIds: request.packageConsentIds } : {}),
        ...(request.sensitive ? { sensitive: true } : {}),
        ...(request.toolCallId ? { toolCallId: request.toolCallId } : {})
      } as unknown as ExtensionUiRequest
      this.payloads.set(id, payload)
      this.host.push({ ch: 'ui-request', payload })
      request.signal?.addEventListener('abort', () => this.deliverUi({ id, cancelled: true }, 'desktop'), { once: true })
    })
  }

  private liveHostUi(id: string): PendingHostUi | undefined {
    const pending = this.pendingHostUi.get(id)
    // 系统休眠或事件循环阻塞后，答复和续时可能先于超时回调到达。
    if (pending && this.payloads.get(id)?.packageConsentIds && Date.now() >= pending.deadline) {
      this.expireHostUi(id)
      return undefined
    }
    return pending
  }

  startHostUiTimer(id: string): { ok: boolean; timeout?: number; deadline?: number; error?: string } {
    const pending = this.liveHostUi(id)
    if (!pending) return { ok: false, error: 'question_not_pending' }
    if (pending.started) return { ok: true, timeout: pending.timeout, deadline: pending.deadline }
    const deadline = Date.now() + pending.timeout
    pending.started = true
    pending.deadline = deadline
    pending.timer = setTimeout(() => this.expireHostUi(id), pending.timeout)
    clearTimeout(pending.hardTimer)
    pending.hardTimer = setTimeout(() => this.expireHostUi(id), pending.timeout + UI_TIMEOUT_HARD)
    this.host.push({ ch: 'ui-deadline', payload: { id, timeout: pending.timeout, deadline } })
    return { ok: true, timeout: pending.timeout, deadline }
  }

  expireHostUiNow(id: string): boolean {
    if (!this.pendingHostUi.has(id)) return false
    this.expireHostUi(id)
    return true
  }

  private expireHostUi(id: string): void {
    const pending = this.pendingHostUi.get(id)
    if (!pending) return
    const payload = this.payloads.get(id)
    const authorization = payload?.purpose === 'approval' || payload?.sensitive === true
    this.pendingHostUi.delete(id)
    this.pending.delete(id)
    if (pending.timer) clearTimeout(pending.timer)
    clearTimeout(pending.hardTimer)
    this.payloads.delete(id)
    this.host.push({ ch: 'ui-resolved', payload: { id, by: 'timeout' } })
    pending.reject(new CapabilityCommandError(
      'question_timeout',
      authorization
        ? pick('确认请求已超时，未获授权。不要执行该操作。', 'The confirmation request expired without approval. Do not perform the action.')
        : pending.started
          ? pick('提问超时，未收到答复。仅在已授权范围内按现有信息继续，汇报时说明假设；必要时再问。审批与高风险确认仍必需。', 'The question timed out without an answer. Continue only within existing authorization, state assumptions in your report and ask later if needed. Approvals and high-risk confirmations still apply.')
          : pick('未确认提问面板已显示。仅在已授权范围内继续，汇报时说明假设。审批与高风险确认仍必需。', 'Display of the question panel was not confirmed. Continue only within existing authorization and state assumptions in your report. Approvals and high-risk confirmations still apply.')
    ))
  }

  extendHostUi(id: string, extraMs?: unknown): { ok: boolean; timeout?: number; deadline?: number; error?: string } {
    const pending = this.liveHostUi(id)
    if (!pending) return { ok: false, error: 'question_not_pending' }
    if (!pending.started) this.startHostUiTimer(id)
    const now = Date.now()
    const deadline = extendDeadline(pending.deadline, now, extraMs)
    const timeout = deadline - now
    if (pending.timer) clearTimeout(pending.timer)
    pending.timeout = timeout
    pending.deadline = deadline
    pending.timer = setTimeout(() => this.expireHostUi(id), timeout)
    clearTimeout(pending.hardTimer)
    pending.hardTimer = setTimeout(() => this.expireHostUi(id), timeout + UI_TIMEOUT_HARD)
    this.host.push({ ch: 'ui-deadline', payload: { id, timeout, deadline } })
    return { ok: true, timeout, deadline }
  }


  handleUi(req: Record<string, unknown>): void {
    const id = String(req.id ?? '')
    const method = String(req.method ?? '')

    if (method === 'notify') {
      this.host.push({ ch: 'notify', payload: { id, method: 'notify', ...req } as never })
      return
    }
    if (method === 'setStatus') {
      this.host.push({
        ch: 'status',
        payload: {
          key: String(req.statusKey ?? 'ext'),
          text: req.statusText === undefined ? undefined : String(req.statusText)
        }
      })
      return
    }
    if (method === 'setTitle') {
      this.host.push({ ch: 'title', payload: String(req.title ?? pick('砚', 'Inkstone')) })
      return
    }
    if (method === 'set_editor_text') {
      this.host.push({ ch: 'editor-text', payload: String(req.text ?? '') })
      return
    }
    if (method === 'setWidget') {
      const lines = Array.isArray(req.widgetLines) ? req.widgetLines.map((x) => String(x)) : undefined
      const placement: 'aboveEditor' | 'belowEditor' = req.widgetPlacement === 'belowEditor' ? 'belowEditor' : 'aboveEditor'
      const payload = { key: String(req.widgetKey ?? 'ext'), lines, placement }
      this.host.push({ ch: 'widget', payload })
      return
    }

    if (id && this.seen.has(id)) return
    if (id) this.seen.add(id)
    if (id) this.pending.add(id)
    const payload = { ...req, id, method, sensitive: Boolean(req.sensitive) } as unknown as ExtensionUiRequest
    if (id) this.payloads.set(id, payload)
    this.host.push({ ch: 'ui-request', payload })
    const timeout = Number(req.timeout)
    if (id && Number.isFinite(timeout) && timeout > 0) this.trackPiExpiry(id, timeout)
  }

  // pi 自己按 timeout 取默认值继续，不会通知宿主；这里只同步待答状态，不替 pi 作答
  private trackPiExpiry(id: string, timeout: number): void {
    this.clearPiExpiry(id)
    const timer = setTimeout(() => {
      this.piExpiry.delete(id)
      if (!this.pending.has(id)) return
      this.pending.delete(id)
      this.payloads.delete(id)
      this.host.push({ ch: 'ui-resolved', payload: { id, by: 'timeout' } })
    }, Math.min(timeout, 2 ** 31 - 2000) + this.piGraceMs)
    timer.unref?.()
    this.piExpiry.set(id, timer)
  }

  private clearPiExpiry(id: string): void {
    const timer = this.piExpiry.get(id)
    if (timer) clearTimeout(timer)
    this.piExpiry.delete(id)
  }

  pendingUiRequests(): ExtensionUiRequest[] {
    for (const id of this.payloads.keys()) {
      if (!this.pending.has(id)) this.payloads.delete(id)
    }
    return [...this.payloads.entries()].map(([id, payload]) => {
      const host = this.pendingHostUi.get(id)
      return host?.started ? { ...payload, timeout: host.timeout, deadline: host.deadline } as ExtensionUiRequest : payload
    })
  }

  private deliverUi(res: HostUiResponse & { id: string }, by: 'desktop' | 'remote'): void {
    void this.respondUi(res, by)
  }

  async answerUiRemotely(
    id: string,
    answer: { value: string } | { confirmed: boolean } | { cancelled: true }
  ): Promise<RemoteUiAnswerResult> {
    const request = this.pendingUiRequests().find((item) => item.id === id)
    if (!request) return { ok: false, code: 'question_not_pending' }
    if (remoteNeedsDesktop(request) && !('cancelled' in answer && answer.cancelled === true)) {
      return { ok: false, code: 'sensitive_confirmation_requires_desktop' }
    }
    // 桌面端对 nativeConfirmation 选择题回 confirmed（首项为允许），发起方只认 confirmed
    const mapped = request.nativeConfirmation && 'value' in answer ? { confirmed: answer.value === request.options?.[0] } : answer
    const result = await this.respondUi({ id, ...mapped } as HostUiResponse & { id: string }, 'remote')
    if (result.ok) return { ok: true }
    return { ok: false, code: result.code === 'pi_down' ? 'pi_down' : 'question_not_pending' }
  }

  async respondUi(res: HostUiResponse & { id: string }, by: 'desktop' | 'remote' = 'desktop'): Promise<UiAnswerResult> {
    const hostPending = this.liveHostUi(res.id)
    const wasPending = !!res.id && this.pending.has(res.id)
    if (res.id?.startsWith('yan-question-') && !hostPending) return { ok: false, code: 'not_pending' }
    if (hostPending) {
      if (hostPending.timer) clearTimeout(hostPending.timer)
      clearTimeout(hostPending.hardTimer)
      this.pendingHostUi.delete(res.id)
      this.pending.delete(res.id)
      hostPending.resolve(res)
    } else {
      const request = this.payloads.get(res.id)
      if (!wasPending || !request || this.writing.has(request)) return { ok: false, code: 'not_pending' }
      this.writing.add(request)
      let written = false
      try {
        written = (await this.host.respondToPi(res)) === true
      } catch {
        written = false
      } finally {
        this.writing.delete(request)
      }
      if (this.payloads.get(res.id) !== request) return { ok: false, code: 'not_pending' }
      if (!written) return { ok: false, code: 'pi_down' }
      if (res.id) { this.pending.delete(res.id); this.clearPiExpiry(res.id) }
    }
    if (res.id) this.payloads.delete(res.id)
    if (wasPending) this.host.push({ ch: 'ui-resolved', payload: { id: res.id, by } })
    return { ok: true }
  }

  cancelPending(): void {
    for (const id of [...this.pending]) this.deliverUi({ id, cancelled: true }, 'desktop')
    // 原生写入可能晚于下一会话的同号问题；在旧会话内完成撤卡。
    this.discardPending()
    this.payloads.clear()
    this.seen.clear()
  }

  rejectPendingHostUi(reason: string): void {
    const error = new Error(reason)
    for (const [id, pending] of this.pendingHostUi) {
      if (pending.timer) clearTimeout(pending.timer)
      clearTimeout(pending.hardTimer)
      this.pendingHostUi.delete(id)
      this.pending.delete(id)
      this.payloads.delete(id)
      this.host.push({ ch: 'ui-resolved', payload: { id, by: 'discarded' } })
      pending.reject(error)
    }
  }

  discardPending(): void {
    for (const id of [...this.pending]) {
      this.payloads.delete(id)
      this.host.push({ ch: 'ui-resolved', payload: { id, by: 'discarded' } })
    }
    this.pending.clear()
    for (const id of [...this.piExpiry.keys()]) this.clearPiExpiry(id)
  }
}
