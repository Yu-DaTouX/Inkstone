import { pick } from '../../shared/ui-lang'
import { dialog, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { VOICE_MAX_WAV_BYTES, type VoiceInputSettings, type VoiceInputStatus, type VoiceLanguage, type VoiceTranscribeResult } from '../../shared/voice-input'
import type { IpcRegistrar } from './registrar'
import type { IpcResult } from '../../shared/ipc-channels'

export const VOICE_PLUGIN = 'voice-input'
const missing = (): string => pick('语音输入插件未安装，请在「设置 → 插件」里安装', 'Voice input plugin is not installed. Install it in Settings → Plugins')

export interface VoicePluginHost {
  installed(id: string): boolean
  inbox(id: string): string
  invoke(id: string, action: string, params?: unknown): Promise<unknown>
}

export interface VoiceIpcDeps {
  plugins: VoicePluginHost
  window: () => BrowserWindow | null
  settings: () => Promise<VoiceInputSettings | undefined>
  saveSettings: (next: VoiceInputSettings) => Promise<void>
}

export function voiceTranscriber(deps: Pick<VoiceIpcDeps, 'plugins' | 'settings'>): (wav: Uint8Array, language?: VoiceLanguage, prompt?: string) => Promise<VoiceTranscribeResult> {
  return async (wav, language, prompt) => {
    if (!deps.plugins.installed(VOICE_PLUGIN)) return { ok: false, error: missing() }
    if (!(wav instanceof Uint8Array) || wav.byteLength < 44) return { ok: false, error: pick('录音为空', 'Recording is empty') }
    if (wav.byteLength > VOICE_MAX_WAV_BYTES) return { ok: false, error: pick('录音太长，请分段录制', 'Recording is too long. Record in parts') }
    const inbox = deps.plugins.inbox(VOICE_PLUGIN)
    const path = join(inbox, `${randomUUID()}.wav`)
    try {
      await mkdir(inbox, { recursive: true })
      await writeFile(path, wav)
      const hint = typeof prompt === 'string' && prompt.trim() ? prompt.trim().slice(-400) : undefined
      return (await deps.plugins.invoke(VOICE_PLUGIN, 'transcribe', { path, language, ...(hint ? { prompt: hint } : {}), settings: await deps.settings() })) as VoiceTranscribeResult
    } catch (error) {
      await rm(path, { force: true }).catch(() => undefined)
      return { ok: false, error: pick(`转写失败：${error instanceof Error ? error.message : String(error)}`, `Transcription failed: ${error instanceof Error ? error.message : String(error)}`) }
    }
  }
}

export function registerVoiceIpc(ipc: IpcRegistrar, deps: VoiceIpcDeps): void {
  const { handle } = ipc
  const installed = (): boolean => deps.plugins.installed(VOICE_PLUGIN)
  const call = async <T = unknown>(action: string, params: Record<string, unknown> = {}): Promise<T> =>
    deps.plugins.invoke(VOICE_PLUGIN, action, { ...params, settings: await deps.settings() }) as Promise<T>
  const status = async (): Promise<VoiceInputStatus | null> => (installed() ? ((await call('details')) as VoiceInputStatus) : null)
  const transcribe = voiceTranscriber(deps)

  handle('yan:voice:available', () => installed())
  handle('yan:voice:status', status)
  handle('yan:voice:prepare', async () => (installed() ? call<IpcResult<'yan:voice:prepare'>>('prepare') : { ok: false, error: missing() }))
  handle('yan:voice:plan', (target: unknown) => {
    const raw = (target ?? {}) as { kind?: unknown; id?: unknown }
    if (raw.kind === 'binary' || raw.kind === 'runtime') return call<IpcResult<'yan:voice:plan'>>('plan', { target: { kind: raw.kind } })
    if (raw.kind === 'model' && typeof raw.id === 'string') return call<IpcResult<'yan:voice:plan'>>('plan', { target: { kind: 'model', id: raw.id } })
    return { ok: false as const, error: pick('下载目标无效', 'Invalid download target') }
  })
  handle('yan:voice:download', (planId: unknown) => call<IpcResult<'yan:voice:download'>>('download', { planId: String(planId ?? '') }))
  handle('yan:voice:cancel', async () => { await call('cancel') })
  handle('yan:voice:pick', async (kind: unknown) => {
    const win = deps.window()
    if (!win || (kind !== 'binary' && kind !== 'model')) return null
    const result = await dialog.showOpenDialog(win, {
      title: kind === 'binary' ? pick('选择 whisper-cli 程序', 'Choose the whisper-cli program') : pick('选择模型文件（whisper.cpp 的 ggml-*.bin 或 transcribe.cpp 的 .gguf）', 'Choose a model file (whisper.cpp ggml-*.bin or transcribe.cpp .gguf)'),
      properties: ['openFile'],
      filters: kind === 'binary' ? [{ name: 'whisper-cli', extensions: ['exe'] }] : [{ name: pick('语音模型', 'Speech model'), extensions: ['bin', 'gguf'] }]
    })
    const path = result.canceled ? undefined : result.filePaths[0]
    if (!path) return null
    const current = (await deps.settings()) ?? {}
    await deps.saveSettings(kind === 'binary' ? { ...current, binaryPath: path } : { ...current, model: { kind: 'file', path } })
    return status()
  })
  handle('yan:voice:transcribe', (wav: unknown, language: unknown, prompt: unknown) =>
    transcribe(wav instanceof Uint8Array ? wav : new Uint8Array(0), language as VoiceLanguage | undefined, typeof prompt === 'string' ? prompt : undefined)
  )
}
