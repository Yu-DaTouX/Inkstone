import { imageCredentialsFor } from '../image-credentials'
import { randomUUID } from 'node:crypto'
import { pick } from '../../shared/ui-lang'
import type { AssistantArtifact, ImageGenerationProgress, MainPush, UIMessage } from '../../shared/ipc'
import type { ExternalApiConfirmationRequest } from '../agent'
import { CapabilityCommandError } from '../capability-server'
import {
  defaultImageModel,
  detectImageProviders,
  generateImage,
  imageProviderEndpoint,
  imageProviderNeedsConfirmation,
  isImageProvider,
  resolveImageProvider,
  waitForImage,
  type ImageGenerationRequest
} from '../image-generation'

function imageFailureDetail(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code ?? 'image_generation_failed')
    : error instanceof Error
      ? error.message
      : 'image_generation_failed'
  const labels: Record<string, string> = {
    external_api_denied: pick('已取消外部图像 API 请求', 'External image API request cancelled'),
    image_cancelled: pick('已停止生图', 'Image generation stopped'),
    image_provider_unavailable: pick('没有可用的图像模型', 'No image model available'),
    image_provider_unknown: pick('不认识的图像服务', 'Unknown image service'),
    image_result_empty: pick('图像服务返回了空文件', 'Image service returned an empty file'),
    artifact_empty: pick('生成结果为空文件', 'Generated output is empty'),
    codex_auth_missing: pick('ChatGPT 登录不可用或已过期，请在设置里重新登录', 'ChatGPT login is unavailable or expired; sign in again in Settings'),
    codex_auth_rejected: pick('ChatGPT 登录被拒绝，请在设置里重新登录', 'ChatGPT login was rejected; sign in again in Settings'),
    codex_rate_limited: pick('ChatGPT 额度已用尽或请求过于频繁', 'ChatGPT quota exhausted or rate limited'),
    codex_image_result_missing: pick('图像服务没有返回图片数据', 'Image service returned no image data'),
    codex_image_tool_not_called: pick('图像服务只回了文字，没有调用出图工具', 'Image service replied with text only without calling the image tool'),
    codex_response_failed: pick('ChatGPT 生图失败', 'ChatGPT image generation failed'),
    image_api_result_missing: pick('图像 API 没有返回图片数据', 'Image API returned no image data'),
    image_api_auth_rejected: pick('图像 API 拒绝了凭证', 'Image API rejected the credentials'),
    image_api_rate_limited: pick('图像 API 额度不足或请求过于频繁', 'Image API quota exceeded or rate limited'),
    google_api_key_missing: pick('没有配置 Google Gemini API key', 'Google Gemini API key is not configured'),
    google_auth_rejected: pick('Google Gemini 拒绝了 API key', 'Google Gemini rejected the API key'),
    google_rate_limited: pick('Google Gemini 额度不足或请求过于频繁', 'Google Gemini quota exceeded or rate limited'),
    google_image_blocked: pick('Google Gemini 拦截了这次生成', 'Google Gemini blocked this generation'),
    google_image_result_missing: pick('Google Gemini 没有返回图片', 'Google Gemini returned no image'),
    doubao_api_key_missing: pick('没有配置火山方舟（豆包）API key', 'Volcengine Ark (Doubao) API key is not configured'),
    doubao_auth_rejected: pick('火山方舟拒绝了 API key（或未开通该模型）', 'Volcengine Ark rejected the API key or model is not enabled'),
    doubao_rate_limited: pick('火山方舟额度不足或请求过于频繁', 'Volcengine Ark quota exceeded or rate limited'),
    doubao_image_result_missing: pick('火山方舟没有返回图片', 'Volcengine Ark returned no image'),
    local_service_missing: pick('本机没有可用的生图服务', 'No local image service available'),
    local_timeout: pick('本机生图超时', 'Local image generation timed out'),
    image_source_outside_project: pick('参考图必须在当前项目或砚的产物目录内', 'Reference image must be inside the current project or Inkstone artifacts folder'),
    image_source_missing: pick('找不到参考图', 'Reference image not found'),
    image_source_unsupported: pick('参考图只支持 PNG / JPEG / WebP', 'Reference image only supports PNG / JPEG / WebP'),
    image_source_too_large: pick('参考图超过 20 MB', 'Reference image exceeds 20 MB'),
    image_source_too_many: pick('参考图最多 4 张', 'At most 4 reference images are allowed')
  }
  const reason = error && typeof error === 'object' && 'reason' in error && typeof (error as { reason?: unknown }).reason === 'string'
    ? (error as { reason: string }).reason
    : ''
  const label = labels[code] ?? (/_http_\d+$/.test(code)
    ? pick(`图像服务返回 HTTP ${code.replace(/^.*_http_/, '')}`, `Image service returned HTTP ${code.replace(/^.*_http_/, '')}`)
    : pick(`生成失败：${code}`, `Generation failed: ${code}`))
  return reason ? pick(`${label}：${reason}`, `${label}: ${reason}`) : label
}

export interface ImageCommandDeps {
  cwd: string
  artifactDir: string
  modelProvider?: string
  sessionFile: () => string | undefined
  latestAssistantMessageId: () => string
  findMessage: (id: string) => UIMessage | undefined
  imageRequests: Set<AbortController>
  confirmExternalApi?: (req: ExternalApiConfirmationRequest) => Promise<boolean> | boolean
  attachArtifact: (artifact: AssistantArtifact, messageId: string, sessionFile: string) => Promise<void>
  push: (msg: MainPush) => void
}

export async function runImageCommand(
  deps: ImageCommandDeps,
  params: Record<string, unknown>
): Promise<{ data?: unknown; summary: Record<string, unknown> }> {
  const request = params as unknown as ImageGenerationRequest
  const prompt = typeof request.prompt === 'string' ? request.prompt.trim() : ''
  if (!prompt) throw new CapabilityCommandError('image_prompt_missing', pick('image.generate 需要 prompt', 'image.generate requires prompt'))
  if (request.provider !== undefined && !isImageProvider(request.provider)) {
    throw new CapabilityCommandError(
      'image_provider_unknown',
      pick('image.generate 的 provider 只能是 auto、codex、openai、compatible、google、doubao、local', 'image.generate provider must be one of auto, codex, openai, compatible, google, doubao, local')
    )
  }
  const messageId = deps.latestAssistantMessageId()
  const sessionFile = deps.sessionFile()
  if (!sessionFile) throw new CapabilityCommandError('session_not_saved', pick('当前会话尚未保存，暂时不能生成并关联产物', 'Current session is not saved yet; cannot generate and attach artifacts'))
  const controller = new AbortController()
  deps.imageRequests.add(controller)
  const cwd = deps.cwd
  const progressId = `image-${randomUUID()}`
  let startedAt = Date.now()
  let provider: Exclude<NonNullable<ImageGenerationRequest['provider']>, 'auto'> | undefined
  let model = ''
  let terminal = false
  const publishProgress = (stage: ImageGenerationProgress['stage'], detail?: string, artifactId?: string): void => {
    if (terminal || (controller.signal.aborted && stage !== 'error')) return
    if (deps.sessionFile() !== sessionFile) return
    terminal = stage === 'done' || stage === 'error'
    const progress: ImageGenerationProgress = {
      id: progressId, stage, startedAt, updatedAt: Date.now(),
      ...(artifactId ? { artifactId } : {}),
      ...(terminal ? { endedAt: Date.now() } : {}),
      ...(provider ? { provider } : {}), model,
      ...(detail ? { detail } : {})
    }
    const message = deps.findMessage(messageId)
    if (!message) return
    const previous = message.imageProgress ?? []
    message.imageProgress = previous.some((item) => item.id === progressId)
      ? previous.map((item) => item.id === progressId ? progress : item)
      : [...previous, progress]
    deps.push({ ch: 'msg-update', payload: { id: messageId, patch: { imageProgress: message.imageProgress } } })
  }
  const checkCancelled = (): void => {
    if (controller.signal.aborted) throw new CapabilityCommandError('image_cancelled', pick('已停止生图', 'Image generation stopped'))
  }

  publishProgress('queued', pick('已加入当前回合', 'Added to the current turn'))
  try {
    const credentials = imageCredentialsFor(deps.modelProvider)
    const availability = await waitForImage(detectImageProviders(credentials), controller.signal)
    checkCancelled()
    const resolved = resolveImageProvider(request.provider, availability)
    provider = resolved === 'unavailable' ? undefined : resolved
    model = typeof request.model === 'string' && request.model.trim() ? request.model.trim() : defaultImageModel(resolved, availability, request)
    if (resolved !== 'unavailable' && resolved !== 'codex' && resolved !== 'mock' && imageProviderNeedsConfirmation(resolved, availability)) {
      publishProgress('confirming', pick('等待确认外部图像 API 请求', 'Waiting for approval of the external image API request'))
      const allowed = await waitForImage(Promise.resolve(deps.confirmExternalApi?.({
        provider: resolved, endpoint: imageProviderEndpoint(resolved, availability), model, prompt, cwd
      })), controller.signal)
      checkCancelled()
      if (!allowed) throw new CapabilityCommandError('external_api_denied', pick('已取消：未获得外部图像 API 请求确认', 'Cancelled: external image API request was not approved'))
      startedAt = Date.now()
    }
    const result = await generateImage({ ...request, prompt, ...(provider ? { provider } : {}) }, {
      cwd, availability, credentials, sessionFile, messageId,
      artifactDir: deps.artifactDir,
      signal: controller.signal,
      onProgress: (stage, detail) => { if (stage !== 'done') publishProgress(stage, detail) }
    })
    checkCancelled()
    model = result.model
    publishProgress('saving', undefined, result.artifact.id)
    await deps.attachArtifact(result.artifact, messageId, sessionFile)
    publishProgress('done', `${result.artifact.filename} · ${result.artifact.bytes} bytes`, result.artifact.id)
    return {
      data: { artifact: result.artifact, provider: result.provider, model: result.model, revisedPrompt: result.revisedPrompt },
      summary: { provider: result.provider, model: result.model, artifactId: result.artifact.id, filename: result.artifact.filename, path: result.artifact.path, bytes: result.artifact.bytes }
    }
  } catch (error) {
    const failure = controller.signal.aborted ? new CapabilityCommandError('image_cancelled', pick('已停止生图', 'Image generation stopped')) : error
    publishProgress('error', imageFailureDetail(failure))
    throw failure
  } finally {
    deps.imageRequests.delete(controller)
  }
}
