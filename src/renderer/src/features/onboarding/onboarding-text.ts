import { defineLabels } from '../../i18n/define-labels'
import type { Lang } from '../../i18n'

export type OnboardingText = typeof ZH

const [ZH, EN] = defineLabels({
  title: ['欢迎使用砚', 'Welcome to Inkstone'],
  subtitle: ['几步配好常用项，之后都能在设置里改。', 'Set up the essentials in a few steps — everything stays editable in Settings.'],
  stepsLabel: ['配置步骤', 'Setup steps'],
  close: ['跳过引导', 'Skip setup'],
  back: ['上一步', 'Back'],
  next: ['下一步', 'Next'],
  optional: ['可跳过', 'Optional'],
  start: ['开始使用', 'Get started'],
  stepOf: ['第 {n} / {total} 步', 'Step {n} of {total}'],
  loading: ['正在读取设置…', 'Loading settings…'],

  stepWelcome: ['开始', 'Start'],
  stepTheme: ['外观', 'Appearance'],
  stepSound: ['提醒', 'Alerts'],
  stepAuth: ['模型接入', 'Model access'],
  stepContext: ['上下文', 'Context'],
  stepDone: ['功能入口', 'Entry points'],

  welcomeTitle: ['先把这几件配置好', 'A few things to set up'],
  welcomeAppearance: ['外观：语言、主题与阅读偏好', 'Appearance: language, theme and reading preferences'],
  welcomeSound: ['提醒：完成、提问与出错时的声音', 'Alerts: sound for done, questions and errors'],
  welcomeAuth: ['模型接入：在设置里登录或填写凭证', 'Model access: sign in or add credentials in Settings'],
  welcomeContext: ['上下文：自动压缩的触发上限', 'Context: the auto-compaction threshold'],

  themeTitle: ['外观', 'Appearance'],
  themeDesc: ['先选界面语言和看得舒服的主题，密度、字号与字体稍后可在设置 → 外观里细调。',
    'Pick your language and a comfortable theme. Density, font size and typefaces are in Settings → Appearance.'],
  themeLabel: ['主题', 'Theme'],
  langLabel: ['语言', 'Language'],
  themeLight: ['浅色', 'Light'],
  themeDark: ['深色', 'Dark'],
  themeNote: ['切换立即生效。', 'Applies immediately.'],

  soundTitle: ['提醒', 'Alerts'],
  soundDesc: ['任务完成、需要你选择或出错时给一个提示音，避免长任务里错过。', 'Play a sound when a task finishes, needs your choice, or errors out.'],
  soundEnable: ['声音提示', 'Sound alerts'],
  soundEnableDesc: ['开启后按事件播放提示音，默认关闭。', 'Plays a cue per event; off by default.'],
  soundVolume: ['音量', 'Volume'],

  authTitle: ['模型接入', 'Model access'],
  authDesc: ['砚通过已配置的模型服务对话。凭证只在设置里填写或登录，本向导不会读取你已保存的登录状态，也不会替你发起请求。',
    'Inkstone talks through your configured model services. Credentials are entered in Settings only — this wizard does not read saved logins or make any request for you.'],
  authNote: ['支持 API Key，也支持订阅制账号（部分服务需先在终端完成一次登录）。',
    'API keys work, as do subscription accounts (some services need a one-time sign-in in the terminal).'],
  authOpen: ['去设置配置模型', 'Configure models in Settings'],
  authModelHint: ['填好凭证后回到这里点「下一步」继续。', 'Once credentials are in, come back and press Next.'],

  contextTitle: ['上下文', 'Context'],
  contextDesc: ['会话上下文超过这个上限时，砚会调用 pi 原生的自动压缩。', 'When a turn grows past this limit, Inkstone calls pi’s native auto-compaction.'],
  contextLimit: ['自动压缩上限', 'Auto-compaction limit'],
  contextNow: ['当前：{n}', 'Current: {n}'],
  contextClamped: ['当前：{n}（窗口较小，实际按 {e} 触发）', 'Current: {n} (small window triggers at {e})'],
  contextNote: ['压缩开关由 pi 管理；窗口未知时按所选上限执行。', 'The on/off switch is managed by pi; with an unknown window the chosen limit applies.'],

  doneTitle: ['可以开始了', 'You are ready'],
  doneDesc: ['这些入口随时可用，键位也可以在设置 → 快捷键里查看。', 'These entry points are always available. Shortcuts live in Settings → Shortcuts.'],
  entryInput: ['在底部输入框提问或派活', 'Ask or delegate in the composer below'],
  entryTerminal: ['用终端直接执行命令', 'Run commands in the terminal'],
  entrySettings: ['设置里改模型、外观与能力', 'Change models, appearance and capabilities in Settings'],
  entrySidebar: ['侧栏管理会话与项目', 'Manage sessions and projects in the sidebar'],
  entryPhone: ['手机连接电脑查看运行', 'Connect your phone to watch runs'],

  artWelcome: ['砚的标志：开口石框与提示符', 'Inkstone mark: an open stone frame with a prompt'],
  artTheme: ['浅色与深色两张界面卡片', 'Light and dark interface cards'],
  artSound: ['铃铛与声波', 'A bell with sound waves'],
  artAuth: ['砚通过插头连到模型服务', 'Inkstone plugged into a model service'],
  artContext: ['上下文卡片堆到上限后压缩', 'Context cards stack up to the limit, then compact'],
  artDone: ['完成徽章', 'Completion badge']
})

export function onboardingText(lang: Lang): OnboardingText {
  return lang === 'en-US' ? EN : ZH
}
