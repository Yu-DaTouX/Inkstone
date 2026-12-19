import type { Lang } from '../../i18n'

const TEXT = {
  'zh-CN': {
    brandLabel: '反馈问题与建议',
    title: '反馈问题与建议',
    description: '会一起发送版本、系统与硬件信息；除你添加的附件外，不包含对话、文件或密钥。',
    message: '想告诉我们什么？',
    messagePlaceholder: '遇到的问题、期望的功能，或任何想法…',
    attachAdd: '添加图片或文件',
    attachHint: '也可以直接粘贴截图或拖进来',
    attachRemove: '移除',
    attachTooMany: '最多添加 {n} 个附件。',
    attachTooLarge: '「{name}」超过 {size}，请压缩后再添加。',
    attachTotalTooLarge: '附件合计不能超过 {size}。',
    contact: '联系方式（可选）',
    contactPlaceholder: '邮箱或其他联系方式，方便回复你',
    cancel: '取消',
    send: '发送',
    sent: '已收到，谢谢你的反馈！',
    done: '完成',
    unavailable: '当前版本无法发送反馈（开发版或已用环境变量关闭）。',
    invalid: '内容为空或过长。',
    failed: '发送失败，请检查网络后再试。',
    telemetryLabel: '发送诊断数据',
    telemetryDesc: '匿名发送错误和功能使用次数，不含对话。',
    telemetryMore: '详情',
    telemetryDetail: '会发送版本、系统、硬件、错误堆栈、启动次数、出错前的操作步骤与各功能的使用次数（含所用内置模型名），不含对话、文件与密钥。',
    coachTitle: '有问题或想法？',
    coachBody: '点左上角的「Inkstone」就能直接告诉我们。',
    coachOk: '知道了'
  },
  'en-US': {
    brandLabel: 'Send feedback',
    title: 'Send feedback',
    description: 'Your app version, OS and hardware info are included. Chats, files and keys are not, except attachments you add.',
    message: 'What would you like to tell us?',
    messagePlaceholder: 'A problem, a feature you want, or any idea…',
    attachAdd: 'Add images or files',
    attachHint: 'You can also paste a screenshot or drop files here',
    attachRemove: 'Remove',
    attachTooMany: 'Up to {n} attachments.',
    attachTooLarge: '“{name}” is larger than {size}. Compress it first.',
    attachTotalTooLarge: 'Attachments can total at most {size}.',
    contact: 'Contact (optional)',
    contactPlaceholder: 'Email or another way to reach you',
    cancel: 'Cancel',
    send: 'Send',
    sent: 'Received. Thanks for the feedback!',
    done: 'Done',
    unavailable: 'Feedback is unavailable in this build (development build or disabled by environment).',
    invalid: 'The message is empty or too long.',
    failed: 'Could not send. Check your network and try again.',
    telemetryLabel: 'Send diagnostics',
    telemetryDesc: 'Sends errors and feature counts anonymously, never chats.',
    telemetryMore: 'Details',
    telemetryDetail: 'Sends version, OS, hardware, error stacks, app launches, the steps before an error, and how often each feature is used (including built-in model names). No chats, files or keys.',
    coachTitle: 'Got a problem or an idea?',
    coachBody: 'Click “Inkstone” in the top-left corner to tell us.',
    coachOk: 'Got it'
  }
} as const

export type FeedbackText = { readonly [K in keyof (typeof TEXT)['zh-CN']]: string }

export function feedbackText(lang: Lang): FeedbackText {
  return lang === 'en-US' ? TEXT['en-US'] : TEXT['zh-CN']
}
