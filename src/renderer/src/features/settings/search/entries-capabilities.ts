import type { SettingsSearchEntry } from './search-model'

export const CAPABILITIES_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  {
    id: 'caps-skills',
    section: 'capabilities',
    tab: 'skills',
    zh: '技能',
    en: 'Skills',
    keywords: ['skill', '停用技能', '启用技能', '删除技能', '打开文件夹', 'enable skill', 'disable skill', '保留到我的技能']
  },
  {
    id: 'caps-extensions',
    section: 'capabilities',
    tab: 'skills',
    zh: '扩展与包',
    en: 'Extensions & packages',
    keywords: ['已装插件', '本地扩展', '扩展', '插件', 'extension', 'plugin', 'pi 包', 'package', '更新扩展', '移除扩展', 'uninstall']
  },
  {
    id: 'caps-global-instructions',
    section: 'capabilities',
    tab: 'skills',
    zh: '指令',
    en: 'Instructions',
    keywords: ['全局指令', '项目指令', 'global instructions', 'AGENTS.md', 'agent.md', 'CLAUDE.md', 'SYSTEM.md', 'APPEND_SYSTEM.md', '系统提示词', '预设', 'profile', '全局规则', '偏好', 'global rules']
  },
  {
    id: 'caps-prompts',
    section: 'capabilities',
    tab: 'skills',
    zh: '提示词模板',
    en: 'Prompt templates',
    keywords: ['prompt', '新建模板', '模板目录', '.pi/prompts', 'new template', 'template folder', '斜杠命令', 'slash command', '隐藏于菜单'],
    more: true
  },
  {
    id: 'caps-mcp-servers',
    section: 'capabilities',
    tab: 'mcp',
    zh: 'MCP 服务',
    en: 'MCP servers',
    keywords: ['mcp', 'pi 原生 MCP', 'mcp.json', '停用 MCP', '启用 MCP', '删除 MCP', '登录', '退出', '重连', 'login', 'logout', 'reconnect']
  },
  {
    id: 'caps-mcp-computer-use',
    section: 'capabilities',
    tab: 'mcp',
    zh: '电脑操作 · Cua Driver',
    en: 'Computer use · Cua Driver',
    keywords: ['Cua Driver', '砚直连', 'Inkstone direct', '检查', 'check', 'verify']
  },
  {
    id: 'caps-mcp-codegraph',
    section: 'capabilities',
    tab: 'mcp',
    zh: 'CodeGraph',
    en: 'CodeGraph',
    keywords: ['codegraph', '代码索引', '建立索引', 'index', '加入 pi MCP']
  },
  {
    id: 'caps-mcp-native-status',
    section: 'capabilities',
    tab: 'mcp',
    zh: '检查当前会话的 MCP 状态',
    en: 'Check MCP status in this session',
    keywords: ['/mcp', 'MCP 状态', 'mcp status', '连接状态']
  },
  {
    id: 'caps-tools-computer-use',
    section: 'capabilities',
    tab: 'tools',
    zh: '电脑操作',
    en: 'Computer use',
    keywords: ['computer use', 'Cua Driver', '屏幕', '点击']
  },
  {
    id: 'caps-tools-codemode',
    section: 'capabilities',
    tab: 'tools',
    zh: 'Codemode',
    en: 'Codemode',
    keywords: ['codemode', '批量调用', '脚本', 'JavaScript', 'batch tools', '自动', 'auto']
  },
  {
    id: 'caps-tools-visual-answers',
    section: 'capabilities',
    tab: 'tools',
    zh: '可视化回答',
    en: 'Visual answers',
    keywords: ['图表', '卡片', '图解', 'chart', 'visual', 'yan-chart']
  },
  {
    id: 'caps-tools-voice',
    section: 'capabilities',
    tab: 'tools',
    zh: '本地转写',
    en: 'Local transcription',
    keywords: ['语音', 'voice', '语音输入', '听写', 'whisper', 'transcription'],
    requires: 'voice-plugin'
  },
  {
    id: 'caps-tools-voice-language',
    section: 'capabilities',
    tab: 'tools',
    zh: '识别语言',
    en: 'Language',
    keywords: ['语音语言', 'voice language', '转写语言', '中文', '英文'],
    requires: 'voice-plugin'
  },
  {
    id: 'caps-tools-search-keys',
    section: 'capabilities',
    tab: 'tools',
    zh: '增强搜索',
    en: 'Enhanced search',
    keywords: ['API Key', 'Tavily', 'Brave', 'Firecrawl', 'Context7', '搜索 Key', '获取 Key', '清除 Key'],
    more: true
  },
  {
    id: 'caps-tools-search-native',
    section: 'capabilities',
    tab: 'tools',
    zh: '订阅自带搜索',
    en: 'Subscription web search',
    keywords: ['服务端搜索', 'web search', 'Claude', 'Codex', 'ChatGPT', '订阅'],
    more: true
  },
  {
    id: 'caps-tools-android',
    section: 'capabilities',
    tab: 'tools',
    zh: '安卓开发',
    en: 'Android development',
    keywords: ['android', 'adb', '安卓', '模拟器', 'emulator', 'SDK', 'JDK', 'Gradle', '真机', '手机调试']
  },
  { id: 'projects-name', section: 'projects', zh: '项目名称', en: 'Project name', keywords: ['项目', '命名', '重命名', 'rename', 'project'] },
  { id: 'projects-icon', section: 'projects', zh: '项目图标', en: 'Project icon', keywords: ['图标颜色', '图标文字', 'icon', 'color', 'monogram'] },
  { id: 'projects-folder', section: 'projects', zh: '项目文件夹', en: 'Project folder', keywords: ['修改项目文件夹', '目录', '路径', 'folder', 'directory', 'path'] },
  { id: 'projects-pin', section: 'projects', zh: '置顶项目', en: 'Pin project', keywords: ['置顶', '固定', 'pin'] },
  { id: 'projects-archive', section: 'projects', zh: '归档项目', en: 'Archive project', keywords: ['归档', '移除项目', '隐藏', 'archive', 'hide'] },
  { id: 'projects-remove', section: 'projects', zh: '删除项目', en: 'Remove project', keywords: ['删除', '删除文件夹', 'remove', 'delete'] },
  {
    id: 'code-git-runtime',
    section: 'code',
    zh: 'Git 与命令行工具',
    en: 'Git & command-line tools',
    keywords: ['git', 'bash', '安装 Git', 'install git', '重装 Git', '移除 Git', '命令行工具']
  },
  {
    id: 'github-account',
    section: 'code',
    zh: 'GitHub 账号',
    en: 'GitHub account',
    keywords: ['gh', 'github', 'cli', '登录', 'login']
  },
  {
    id: 'github-clone-dir',
    section: 'code',
    zh: '克隆目录',
    en: 'Clone folder',
    keywords: ['克隆', '仓库', 'clone', 'repository', '默认目录']
  },
  {
    id: 'caps-tools-voice-setup',
    section: 'capabilities',
    tab: 'tools',
    zh: '转写程序与模型',
    en: 'Program & models',
    keywords: ['转写程序', '语音模型', '下载模型', 'whisper', 'model', 'download', '选择模型文件'],
    more: true,
    requires: 'voice-plugin'
  },
  {
    id: 'caps-market-inkstone',
    section: 'capabilities',
    tab: 'market',
    zh: '砚插件',
    en: 'Inkstone plugins',
    keywords: ['Hermes', 'CodeGraph', '加入 pi MCP', '插件市场', 'market', 'plugin', '语音输入', 'voice input', 'ComfyUI', 'Minecraft']
  },
  {
    id: 'caps-market-pi',
    section: 'capabilities',
    tab: 'market',
    zh: '社区插件（pi）',
    en: 'Community plugins (pi)',
    keywords: ['搜索插件', 'npm', 'pi.dev', '浏览目录', 'package search']
  },
  {
    id: 'caps-market-install',
    section: 'capabilities',
    tab: 'market',
    zh: '安装插件',
    en: 'Install a package',
    keywords: ['安装扩展', 'install', '安装源', '仅本项目', 'npm:']
  }
]
