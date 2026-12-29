import type { MarketKind, MarketOrigin, MarketTrust } from '../../../../shared/market'
import type { PiCompatLevel } from '../../../../shared/pi-package-compat'

export function compatBadgeTone(level: PiCompatLevel): 'ok' | 'accent' | 'warn' | 'muted' | 'error' {
  switch (level) {
    case 'verified': return 'ok'
    case 'likely': return 'accent'
    case 'adapted': return 'warn'
    case 'unknown': return 'muted'
    case 'unsupported':
    case 'tui-only': return 'error'
  }
}

export function marketText(lang: string) {
  const en = lang === 'en-US'
  return {
    title: en ? 'Plugin Market' : '插件市场',
    subtitle: en
      ? 'Unified catalog for Inkstone plugins, MCP servers, Skills, and pi packages'
      : '砚插件、MCP 服务、Skill 与 pi 扩展包的统一发现与管理',
    tabDiscover: en ? 'Discover' : '探索',
    tabInstalled: en ? 'Installed' : '已安装',
    tabSources: en ? 'Sources' : '来源管理',
    refresh: en ? 'Refresh' : '刷新',
    backToMarket: en ? 'Plugin Market' : '插件市场',
    viewAll: en ? 'View all' : '显示全部',
    searchPlaceholder: en
      ? 'Search MCP, Skills, plugins, or paste npm: / GitHub repo / local path...'
      : '搜索 MCP、Skill、插件，或粘贴 npm: / GitHub 仓库 / 本地路径…',
    searchBtn: en ? 'Search' : '搜索',
    hideTuiOnly: en ? 'Hide TUI-only pi' : '隐藏仅 TUI',
    sortDownloads: en ? 'By downloads' : '按下载量',
    downloadsHint: (count: string) => (en ? `${count} npm downloads in the last 30 days` : `近 30 天 npm 下载 ${count} 次`),
    bilingualTranslate: en ? 'Auto translate' : '流式对照翻译',
    translating: en ? 'Translating...' : '正在流式翻译…',
    modeBilingual: en ? 'Bilingual' : '双语对照',
    modeTranslated: en ? 'Translated' : '仅译文',
    modeOriginal: en ? 'Original' : '仅原文',
    contextSummary: (bundled: number, mcpActive: number, skills: number, pi: number) =>
      en
        ? `Installed: ${bundled} plugins · ${mcpActive} active MCP · ${skills} Skills · ${pi} pi`
        : `当前已装：${bundled} 砚插件 · ${mcpActive} 启用 MCP · ${skills} Skill · ${pi} pi 包`,
    allKinds: en ? 'All' : '全部',
    kindLabel: (kind: MarketKind): string => {
      switch (kind) {
        case 'bundle': return en ? 'Plugins' : '砚插件'
        case 'mcp': return 'MCP'
        case 'skill': return 'Skill'
        case 'pi-package': return en ? 'pi Packages' : 'pi 扩展包'
        case 'export': return en ? 'Integrations' : '配套集成'
      }
    },
    trustLabel: (trust: MarketTrust): string => {
      switch (trust) {
        case 'official': return en ? 'Official' : '官方'
        case 'curated': return en ? 'Curated' : '精选'
        case 'community': return en ? 'Community' : '社区'
      }
    },
    originLabel: (origin: MarketOrigin): string => {
      switch (origin) {
        case 'official': return en ? 'Inkstone Curated' : '砚精选目录'
        case 'custom-catalog': return en ? 'Custom Catalog' : '自定义目录'
        case 'mcp-registry': return 'MCP Registry'
        case 'github-skills': return 'GitHub Skills'
        case 'skill-directory': return 'Skill Directory'
        case 'npm-pi': return 'npm'
        case 'git-repo': return 'Git'
        case 'local': return en ? 'Local' : '本机'
      }
    },
    sectionGroupLabel: (group: string): string => {
      switch (group) {
        case 'featured-mcp': return en ? 'Popular MCP' : '热门 MCP'
        case 'featured-skill': return en ? 'Popular Skills' : '热门 Skill'
        case 'featured-official': return en ? 'Inkstone Plugins & Integrations' : '砚官方插件与集成'
        case 'featured-pi': return en ? 'pi Packages' : 'pi 扩展包'
        case 'mcp-dev': return en ? 'Development & Code' : '开发与代码'
        case 'mcp-workspace': return en ? 'Workspace & Productivity' : '办公与协作'
        case 'mcp-data': return en ? 'Data & Databases' : '数据与数据库'
        case 'mcp-search': return en ? 'Search & Web' : '搜索与网页'
        case 'mcp-local': return en ? 'Local & Reasoning' : '本地与思维工具'
        case 'mcp-community': return en ? 'Community MCP Registry' : '社区 MCP Registry'
        default: return group
      }
    },
    compatLabel: (level: PiCompatLevel): string => {
      switch (level) {
        case 'verified': return en ? 'Verified compatible' : '已验证兼容'
        case 'likely': return en ? 'Likely compatible' : '预计兼容'
        case 'adapted': return en ? 'Partially compatible' : '部分兼容'
        case 'unknown': return en ? 'Unverified' : '待验证'
        case 'unsupported':
        case 'tui-only': return en ? 'Incompatible' : '不兼容'
      }
    },
    providedBy: (publisher: string) => (en ? `Provided by ${publisher}` : `由 ${publisher} 提供`),
    installed: en ? 'Installed' : '已安装',
    notInstalled: en ? 'Not installed' : '未安装',
    updateAvailable: en ? 'Update' : '可更新',
    aiInstall: en ? 'AI Install' : 'AI 安装',
    aiInstallHint: en ? 'Opens a new session with a ready-to-run install & review prompt' : '打开新会话并填入带自动审核的安装提示词',
    directInstall: en ? 'Direct Install' : '直接安装',
    directInstallConfirm: en ? 'Confirm Direct Install' : '确认直接安装',
    install: en ? 'Install' : '安装',
    installAdaptive: en ? 'Install & Adapt' : '适配安装',
    forceInstallTui: en ? 'Developer: Direct install anyway' : '开发者：直接强制安装',
    remove: en ? 'Uninstall' : '卸载',
    exportBtn: en ? 'Export to folder' : '导出到目录',
    addMcp: en ? 'Add to MCP' : '加入 MCP',
    openSource: en ? 'Website / Source' : '开发者与源码',
    openSettings: en ? 'Manage in Settings' : '在设置中管理',
    inspectCompat: en ? 'Deep Source Check' : '深度源码兼容检测',
    applyCompat: en ? 'Apply Compatibility Filter' : '应用兼容适配（过滤不兼容项）',
    scopeGlobal: en ? 'Global (all sessions)' : '全局（所有会话）',
    scopeProject: en ? 'Current project only' : '仅当前项目',
    tryInChat: en ? 'Try in chat' : '去会话试试',
    close: en ? 'Close' : '关闭',
    sectionAbout: en ? 'Overview' : '简介',
    sectionConnector: en ? 'Connector & Accounts' : '连接器与多账号设置',
    sectionTarget: en ? 'Install Behavior' : '安装与生效说明',
    sectionCompat: en ? 'pi Compatibility Analysis' : 'pi 包兼容性分析',
    sectionPerms: en ? 'Security & Access' : '安全与访问权限',
    sectionPrereqs: en ? 'Auth & Prerequisites' : '鉴权与前置条件',
    sectionExamples: en ? 'Try it' : '试一试',
    sectionRelated: en ? 'Related' : '相关推荐',
    metaDeveloper: en ? 'Developer' : '开发者',
    metaCategory: en ? 'Type & Source' : '类型与来源',
    metaSecurity: en ? 'Security & Review' : '安全与访问',
    metaAuth: en ? 'Authorization' : '授权',
    metaVersion: en ? 'Version' : '版本',
    metaMore: en ? 'More info' : '更多信息',
    authNotRequired: en ? 'No sign-in required' : '免登录可用',
    authViaAi: en ? 'Guided securely during AI Install' : '安装时由 AI 安全引导',
    securityAutoReview: en
      ? 'AI Install automatically audits source, commands, and permissions before applying.'
      : '点击 AI 安装时将自动审查源码、命令与权限边界',
    emptyDiscover: en ? 'No matching items found. Try another keyword or enable more sources.' : '没有找到匹配项，试试更换关键词或在「来源管理」开启更多目录源。',
    emptyInstalled: en ? 'No plugins, MCP servers, Skills, or pi packages installed yet.' : '当前还没有安装插件、MCP 服务、Skill 或 pi 扩展包。',
    sourcesIntro: en
      ? 'Enable public registries or add custom GitHub Skill repos and HTTPS catalog JSON sources.'
      : '自由开关公共生态源，或添加个人/团队的 GitHub Skill 仓库与自定义 HTTPS 目录。',
    addRepoPlaceholder: 'owner/repo (e.g. anthropics/skills)',
    addCatalogPlaceholder: 'https://example.com/inkstone-catalog.json',
    addBtn: en ? 'Add' : '添加',
    deleteBtn: en ? 'Remove' : '移除',
    savedSources: en ? 'Sources saved.' : '来源配置已保存。',
    settingsJumpDesc: en
      ? 'Plugin Market now lives at the top of the sidebar with full multi-source search, pi compatibility adaptation, and installed management.'
      : '插件市场现已移至侧边栏上方，支持多源聚合检索、pi 包兼容度适配与已安装全景管理。',
    openFullMarket: en ? 'Open Plugin Market' : '打开插件市场'
  }
}
