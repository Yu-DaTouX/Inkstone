import { defineLabels } from '../../i18n/define-labels'
import type { Lang } from '../../i18n'

export type OnboardingText = typeof ZH

const [ZH, EN] = defineLabels({
  title: ['欢迎使用砚', 'Welcome to Inkstone'],
  brand: ['砚', 'Inkstone'],
  brandTagline: ['住在你电脑上的全能助手', 'An all-round agent on your computer'],
  stepsLabel: ['引导步骤', 'Setup steps'],
  close: ['跳过引导', 'Skip setup'],
  back: ['上一步', 'Back'],
  next: ['下一步', 'Next'],
  later: ['稍后再说', 'Later'],
  start: ['开始使用', 'Get started'],
  stepOf: ['第 {n} / {total} 步', 'Step {n} of {total}'],
  loading: ['正在读取设置…', 'Loading settings…'],

  stepWelcome: ['欢迎', 'Welcome'],
  stepAuth: ['连接模型', 'Connect a model'],
  stepAlerts: ['提醒', 'Alerts'],
  stepStart: ['开始', 'Start'],

  welcomeTitle: ['你好，我是砚', 'Hi, I’m Inkstone'],
  welcomeDesc: ['写代码、整理文件、做表格和网页、操作浏览器，都可以直接交给我。先花一分钟把基础设好，之后随时能在设置里改。',
    'Hand me code, file chores, spreadsheets, web pages or browser tasks. Take a minute to set the basics — everything stays editable in Settings.'],
  langLabel: ['语言', 'Language'],
  themeLabel: ['主题', 'Theme'],
  themeLight: ['浅色', 'Light'],
  themeDark: ['深色', 'Dark'],
  themeOled: ['OLED 黑', 'OLED black'],

  authTitle: ['连接一个模型', 'Connect a model'],
  authDesc: ['砚要接入至少一个模型服务才能干活。已有 ChatGPT、Claude 等订阅可以直接登录，也可以粘贴 API Key。',
    'Inkstone needs at least one model service to work. Sign in with a ChatGPT, Claude or similar subscription, or paste an API key.'],
  authSubs: ['用订阅账号登录', 'Sign in with a subscription'],
  authKeys: ['或者填写 API Key', 'Or use an API key'],
  authMore: ['更多服务', 'More providers'],
  authMorePlaceholder: ['选择服务…', 'Choose a provider…'],
  authReady: ['已连接', 'Connected'],
  authConnected: ['已连接：{names}', 'Connected: {names}'],
  authPrivacy: ['凭证只保存在这台电脑上。', 'Credentials are stored on this computer only.'],
  authSkipHint: ['没连模型也能先看看界面，之后在 设置 → 模型 里连接。', 'You can look around first and connect later in Settings → Models.'],
  authAllSettings: ['在设置里查看全部选项', 'See all options in Settings'],
  authKeyFor: ['{name} 的 API Key', 'API key for {name}'],

  alertsTitle: ['任务跑完时提醒你', 'Get a heads-up when tasks finish'],
  alertsDesc: ['长任务不用一直盯着。完成、需要你选择或出错时，砚会响一声。', 'No need to watch long tasks. Inkstone chimes when it finishes, needs your choice, or hits an error.'],
  soundEnable: ['声音提示', 'Sound alerts'],
  soundEnableDesc: ['完成、提问与出错时各有不同的提示音。', 'Distinct cues for done, questions and errors.'],
  soundVolume: ['音量', 'Volume'],
  soundTry: ['试听', 'Preview'],

  startTitle: ['从一件小事开始', 'Start with something small'],
  startDesc: ['挑一个试试，会填进输入框，你可以先改再发送。', 'Pick one to try. It goes into the composer so you can edit before sending.'],
  startFolder: ['工作文件夹', 'Working folder'],
  startFolderNone: ['还没有选择', 'Not chosen yet'],
  startFolderChange: ['换一个', 'Change'],
  startFolderHint: ['砚会在这个文件夹里读写文件。', 'Inkstone reads and writes files in this folder.'],
  startNoModel: ['还没有连接模型，点示例会先带你去连接。', 'No model connected yet; picking an example takes you to connect one first.'],
  startConnect: ['去连接', 'Connect'],
  startNoGit: ['没装 Git：Agent 改坏文件后没法撤回，也看不到改动对比。', 'Git is not installed: changes can’t be undone or reviewed.'],
  startInstallGit: ['安装 Git', 'Install Git'],
  exampleExploreTitle: ['认识这个文件夹', 'Explore this folder'],
  exampleExploreDesc: ['看看里面有什么，几句话讲清楚', 'See what’s inside and sum it up'],
  exampleExplorePrompt: ['帮我看看当前文件夹里有什么，用几句话概括它是做什么的。', 'Look through the current folder and sum up in a few sentences what it is for.'],
  exampleWebTitle: ['做一个小网页', 'Build a small web page'],
  exampleWebDesc: ['番茄钟，能开始、暂停和重置', 'A Pomodoro timer with start, pause and reset'],
  exampleWebPrompt: ['做一个番茄钟网页小工具：界面简洁，能开始、暂停和重置。', 'Build a small Pomodoro timer web page with a clean layout and start, pause and reset.'],
  exampleSheetTitle: ['整理一张表格', 'Make a spreadsheet'],
  exampleSheetDesc: ['本月开支模板，带分类汇总', 'A monthly expense template with category totals'],
  exampleSheetPrompt: ['帮我做一个本月开支记录的 Excel 表格模板，带分类和汇总。', 'Make an Excel template for tracking this month’s expenses, with categories and totals.'],

  artWelcome: ['浅色与深色两张界面卡片', 'Light and dark interface cards'],
  artAuth: ['砚通过插头连到模型服务', 'Inkstone plugged into a model service'],
  artAlerts: ['铃铛与声波', 'A bell with sound waves'],
  artStart: ['完成徽章', 'Completion badge']
})

export function onboardingText(lang: Lang): OnboardingText {
  return lang === 'en-US' ? EN : ZH
}
