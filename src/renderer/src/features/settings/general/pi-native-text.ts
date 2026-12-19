import type { Lang } from '../../../i18n'
import { defineLabels } from '../../../i18n/define-labels'

export type PiNativeText = typeof ZH

const [ZH, EN] = defineLabels({
  effectNote: ['新会话生效。', 'Applies to new sessions.'],
  loadFailed: ['读取 pi 设置失败。', 'Could not read pi settings.'],
  saveFailed: ['保存 pi 设置失败。', 'Could not save pi settings.'],
  retryCount: ['最多重试', 'Max retries'],
  retryTimes: [(n: number): string => `${n} 次`, (n: number) => `${n}×`],
  retryDelay: ['首次重试等待', 'First retry delay'],
  retryDelayDesc: ['之后每次加倍，新会话生效。', 'Doubles each time; applies to new sessions.'],
  seconds: [(n: number): string => `${n} 秒`, (n: number) => `${n}s`],
  minutes: [(n: number): string => `${n} 分钟`, (n: number) => `${n} min`],
  requests: ['模型请求', 'Model requests'],
  idleTimeout: ['连接空闲超时', 'Connection idle timeout'],
  idleTimeoutDesc: ['模型久不出字就断开，本地模型可调长。', 'Drops a silent model; raise for slow local ones.'],
  idleOff: ['不限制', 'No limit'],
  cacheWarming: ['缓存预热', 'Cache warming'],
  cacheWarmingDesc: ['连续对话更快更省，会多发后台请求。', 'Faster, cheaper follow-ups; adds background requests.'],
  cacheOff: ['关闭', 'Off'],
  cacheStreaming: ['运行时', 'While running'],
  cacheIdle: ['空闲时也预热', 'Also when idle'],
  images: ['图片', 'Images'],
  imagesAutoResize: ['自动缩小大图', 'Shrink large images'],
  imagesBlock: ['不向模型发送图片', 'Never send images to the model'],
  imagesBlockDesc: ['含附件和工具读到的图。', 'Includes attachments and tool reads.'],
  thinking: ['各模型默认思考档位', 'Default thinking per model'],
  thinkingDesc: ['其余模型用全局默认。', 'Others use the global default.'],
  thinkingEmpty: ['还没有为单个模型设置档位。', 'No per-model levels yet.'],
  thinkingModel: ['模型', 'Model'],
  thinkingLevel: ['思考档位', 'Thinking level'],
  thinkingAdd: ['添加', 'Add'],
  thinkingAddPick: ['选一个模型…', 'Pick a model…'],
  thinkingRemove: ['移除', 'Remove'],
  thinkingNoModels: ['先连上模型服务。', 'Connect a provider first.'],
  trust: ['项目默认信任', 'Default project trust'],
  trustDesc: ['用于还没选过的项目。', 'For projects not yet decided.'],
  trustAsk: ['每次询问', 'Ask each time'],
  trustAlways: ['总是信任', 'Always trust'],
  trustNever: ['从不信任', 'Never trust'],
  share: ['会话分享', 'Session sharing'],
  shareDesc: ['在 pi 终端用 /share 时传到哪。', 'Where /share uploads from the pi terminal.'],
  shareAuto: ['自动', 'Auto'],
  shareGist: ['GitHub Gist', 'GitHub Gist'],
  shareRadius: ['Radius', 'Radius']
})

export function piNativeText(lang: Lang): PiNativeText {
  return lang === 'en-US' ? EN : ZH
}
