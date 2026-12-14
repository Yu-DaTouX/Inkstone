import type { Lang } from '../../i18n'

const TEXT = {
  'zh-CN': {
    brandLabel: '反馈问题与建议',
    title: '反馈问题与建议',
    description: '会一起发送版本、系统与硬件信息，不包含对话、文件或密钥。',
    message: '想告诉我们什么？',
    messagePlaceholder: '遇到的问题、期望的功能，或任何想法…',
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
    telemetryDesc: '帮助改进砚：仅含版本、系统、硬件与错误堆栈，不含对话、文件与密钥。',
    coachTitle: '有问题或想法？',
    coachBody: '点左上角的「Inkstone」就能直接告诉我们。',
    coachOk: '知道了'
  },
  'en-US': {
    brandLabel: 'Send feedback',
    title: 'Send feedback',
    description: 'Your app version, OS and hardware info are included. Chats, files and keys are not.',
    message: 'What would you like to tell us?',
    messagePlaceholder: 'A problem, a feature you want, or any idea…',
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
    telemetryDesc: 'Helps improve Inkstone: only version, OS, hardware and error stacks. No chats, files or keys.',
    coachTitle: 'Got a problem or an idea?',
    coachBody: 'Click “Inkstone” in the top-left corner to tell us.',
    coachOk: 'Got it'
  }
} as const

export type FeedbackText = { readonly [K in keyof (typeof TEXT)['zh-CN']]: string }

export function feedbackText(lang: Lang): FeedbackText {
  return lang === 'en-US' ? TEXT['en-US'] : TEXT['zh-CN']
}
