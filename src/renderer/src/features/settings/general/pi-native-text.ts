import type { Lang } from '../../../i18n'
import { defineLabels } from '../../../i18n/define-labels'

export type PiNativeText = typeof ZH

const [ZH, EN] = defineLabels({
  effectNote: ['新会话生效。', 'Applies to new sessions.'],
  loadFailed: ['读取 pi 设置失败。', 'Could not read pi settings.'],
  saveFailed: ['保存 pi 设置失败。', 'Could not save pi settings.'],
  retryCount: ['最多重试', 'Max retries'],
  retryCountDesc: ['请求出错后最多自动重试几次。', 'Retries after a failed request.'],
  retryTimes: [(n: number): string => `${n} 次`, (n: number) => `${n}×`],
  retryDelay: ['首次重试等待', 'First retry delay'],
  retryDelayDesc: ['之后每次等待时间加倍。', 'Each later retry waits twice as long.'],
  seconds: [(n: number): string => `${n} 秒`, (n: number) => `${n}s`],
  minutes: [(n: number): string => `${n} 分钟`, (n: number) => `${n} min`],
  requests: ['模型请求', 'Model requests'],
  idleTimeout: ['连接空闲超时', 'Connection idle timeout'],
  idleTimeoutDesc: ['等待响应的最长间隔；本地模型可调长。', 'Longest wait for a response; raise for slow local models.'],
  idleOff: ['不限制', 'No limit'],
  cacheWarming: ['缓存预热', 'Cache warming'],
  cacheWarmingDesc: ['保持提示缓存；「空闲时」在两轮间也预热。', 'Keeps the prompt cache warm; Idle also warms between turns.'],
  cacheOff: ['关闭', 'Off'],
  cacheStreaming: ['运行时', 'While running'],
  cacheIdle: ['空闲时也预热', 'Also when idle'],
  images: ['图片', 'Images'],
  imagesAutoResize: ['自动缩小大图', 'Shrink large images'],
  imagesAutoResizeDesc: ['发送前缩小过大的图片。', 'Resize oversized images before sending.'],
  imagesBlock: ['不向模型发送图片', 'Never send images to the model'],
  imagesBlockDesc: ['附件与工具读到的图片都不发给模型。', 'Withhold attached and tool-read images.'],
  thinking: ['各模型默认思考档位', 'Default thinking per model'],
  thinkingDesc: ['切到这些模型时自动换档；其余用全局默认。', 'Applied when switching to these models; others use the global default.'],
  thinkingEmpty: ['还没有为单个模型设置档位。', 'No per-model levels yet.'],
  thinkingModel: ['模型', 'Model'],
  thinkingLevel: ['思考档位', 'Thinking level'],
  thinkingAdd: ['添加', 'Add'],
  thinkingRemove: ['移除', 'Remove'],
  thinkingNoModels: ['模型列表为空，连上模型服务后再设置。', 'The model list is empty; connect a provider first.'],
  trust: ['项目默认信任', 'Default project trust'],
  trustDesc: ['新项目没有信任决定时怎么处理。', 'How new projects are treated without a saved decision.'],
  trustAsk: ['每次询问', 'Ask each time'],
  trustAlways: ['总是信任', 'Always trust'],
  trustNever: ['从不信任', 'Never trust'],
  share: ['会话分享', 'Session sharing'],
  shareDesc: ['仅影响 pi 终端；砚的 /share 固定用 GitHub Gist。', 'Pi terminal only; Inkstone /share always uses GitHub Gist.'],
  shareAuto: ['自动', 'Auto'],
  shareGist: ['GitHub Gist', 'GitHub Gist'],
  shareRadius: ['Radius', 'Radius']
})

export function piNativeText(lang: Lang): PiNativeText {
  return lang === 'en-US' ? EN : ZH
}
