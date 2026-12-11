import type { ImageService } from '../../../../../shared/image-config'
import { defineLabels } from '../../../i18n/define-labels'
import type { Lang } from '../../../i18n/lang'

interface ImageText {
  title: string
  description: string
  defaultService: string
  auto: string
  unavailable: string
  mock: string
  autoHint: string
  service: Record<ImageService, string>
  note: Record<ImageService, string>
  signedIn: string
  notSignedIn: string
  detected: string
  notDetected: string
  keySaved: string
  keyElsewhere: string
  noKey: string
  inUse: string
  current: string
  complexity: string
  complexityDesc: string
  complexityDefault: string
  complexityLow: string
  complexityMedium: string
  complexityHigh: string
  baseUrl: string
  model: string
  keyPlaceholder: string
  keyReplace: string
  keyOverride: string
  save: string
  clear: string
  keySavedMsg: string
  keyClearedMsg: string
  failed: string
}

const [zh, en] = defineLabels<ImageText>({
  title: ['生图', 'Image generation'],
  description: ['模型留空用默认值，Key 只存在本机。', 'Empty model uses the default. Keys stay on this device.'],
  defaultService: ['默认服务', 'Default service'],
  auto: ['自动', 'Auto'],
  unavailable: ['无可用服务', 'No service available'],
  mock: ['本地预览', 'Local preview'],
  autoHint: ['取第一个可用的，当前是「{name}」', 'First available, now "{name}"'],
  service: {
    codex: ['ChatGPT 登录', 'ChatGPT sign-in'],
    compatible: ['兼容接口', 'Compatible endpoint'],
    openai: ['OpenAI', 'OpenAI'],
    google: ['Google', 'Google'],
    doubao: ['豆包', 'Doubao'],
    local: ['本地服务', 'Local service'],
  },
  note: {
    codex: ['用已登录的 ChatGPT 账号，模型和强度由 ChatGPT 决定。', 'Uses your ChatGPT sign-in; ChatGPT picks the model and level.'],
    compatible: ['兼容 OpenAI 图像接口的中转或自建服务。', 'Any relay or self-hosted OpenAI-style image API.'],
    openai: ['不填 Key 就用「API Key」里的。', 'Falls back to the key under "API Key".'],
    google: ['不填 Key 就用「API Key」里的。', 'Falls back to the key under "API Key".'],
    doubao: ['不填 Key 就用「API Key」里的火山方舟 Key。', 'Falls back to the Volcengine Ark key under "API Key".'],
    local: ['自动检测本机 SD WebUI 等服务。', 'Detects SD WebUI and similar services.'],
  },
  signedIn: ['已登录', 'Signed in'],
  notSignedIn: ['未登录', 'Not signed in'],
  detected: ['已检测到', 'Detected'],
  notDetected: ['未检测到', 'Not detected'],
  keySaved: ['已保存 key', 'Key saved'],
  keyElsewhere: ['已有 key（来自其他设置）', 'Key found elsewhere'],
  noKey: ['未配置', 'Not set'],
  inUse: ['默认', 'Default'],
  current: ['当前：{name}', 'Current: {name}'],
  complexity: ['思考强度', 'Thinking level'],
  complexityDesc: ['只对 GPT Image 2.6 有效。', 'GPT Image 2.6 only.'],
  complexityDefault: ['默认', 'Default'],
  complexityLow: ['低', 'Low'],
  complexityMedium: ['中', 'Medium'],
  complexityHigh: ['高', 'High'],
  baseUrl: ['接口地址', 'Endpoint'],
  model: ['模型', 'Model'],
  keyPlaceholder: ['粘贴 API key', 'Paste API key'],
  keyReplace: ['已保存，输入新 key 可替换', 'Saved. Enter a new key to replace it'],
  keyOverride: ['输入后优先使用这里的 key', 'A key entered here takes priority'],
  save: ['保存', 'Save'],
  clear: ['清除', 'Clear'],
  keySavedMsg: ['key 已保存', 'Key saved'],
  keyClearedMsg: ['key 已清除', 'Key cleared'],
  failed: ['保存失败', 'Could not save']
})

export function imageText(lang: Lang): ImageText {
  return lang === 'en-US' ? en : zh
}
