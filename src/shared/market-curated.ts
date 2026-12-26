import type { MarketItem, MarketMcpConfigField, MarketMcpInstance } from './market'
import { mcpMatchesSpec } from './market'
export { DEFAULT_GITHUB_SKILL_REPOS, type CuratedSkillRepoInfo } from './market'

export type CuratedMcpGroup = 'dev' | 'workspace' | 'data' | 'search' | 'local'

interface CuratedMcpDef {
  id: string
  name: string
  publisher: string
  category: MarketItem['category']
  group: CuratedMcpGroup
  desc: string
  descEn: string
  url: string
  tags: string[]
  command?: string
  args?: string[]
  mcpUrl?: string
  oauth?: boolean
  requiredEnv?: string[]
  supportsMultiAccount?: boolean
  accountLabelHint?: string
  configFields?: MarketMcpConfigField[]
  matchTokens?: string[]
  examples?: string[]
  examplesEn?: string[]
}

const CURATED_MCPS: readonly CuratedMcpDef[] = [
  // ── 开发与代码 ──────────────────────────────────────────────────
  {
    id: 'github-mcp',
    name: 'GitHub',
    publisher: 'GitHub',
    category: 'coding',
    group: 'dev',
    desc: 'GitHub 官方 MCP 服务，检索仓库、管理 Issue、审查 Pull Request 与追踪 Actions；支持多账号并行。',
    descEn: 'Official GitHub MCP server for repos, issues, pull requests, and Actions; supports multiple accounts.',
    url: 'https://github.com/github/github-mcp-server',
    tags: ['mcp', 'group:dev', 'github', 'git', 'pr', 'multi-account'],
    mcpUrl: 'https://api.githubcopilot.com/mcp/',
    oauth: true,
    requiredEnv: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
    supportsMultiAccount: true,
    accountLabelHint: 'work / personal',
    matchTokens: ['github-mcp', 'api.githubcopilot.com/mcp'],
    configFields: [
      { key: 'GITHUB_HOST', label: '自定义 GitHub Enterprise 地址（可选）', labelEn: 'GitHub Enterprise host (optional)', kind: 'env', placeholder: 'github.company.com' },
      { key: 'GITHUB_PERSONAL_ACCESS_TOKEN', label: '账号鉴权（由 AI 引导安全登录/凭据管理）', labelEn: 'Auth token (guided securely via AI)', kind: 'secret' }
    ],
    examples: [
      '列出当前仓库最近 5 个待审查的 Pull Request 并总结风险点',
      '帮我把刚定位的 Bug 整理成一份规范的 GitHub Issue 草稿'
    ],
    examplesEn: [
      'List the 5 most recent open PRs in this repo and highlight risks',
      'Draft a structured GitHub issue from the bug we just diagnosed'
    ]
  },
  {
    id: 'playwright',
    name: 'Playwright',
    publisher: 'Microsoft',
    category: 'coding',
    group: 'dev',
    desc: '微软官方浏览器自动化 MCP，基于无障碍快照精准操控网页、填写表单与执行端到端回归测试。',
    descEn: 'Official Microsoft browser automation MCP using structured accessibility snapshots.',
    url: 'https://github.com/microsoft/playwright-mcp',
    tags: ['mcp', 'group:dev', 'browser', 'testing', 'playwright'],
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    matchTokens: ['@playwright/mcp', 'playwright-mcp'],
    configFields: [
      { key: '--browser', label: '浏览器内核（可选）', labelEn: 'Browser engine (optional)', kind: 'text', placeholder: 'chrome / msedge / chromium' }
    ],
    examples: [
      '打开本地预览地址，走一遍登录到下单流程并截图验证',
      '检查这个页面在移动端窄屏下有没有按钮溢出或控制台报错'
    ],
    examplesEn: [
      'Open our local preview URL and run an end-to-end checkout smoke check',
      'Inspect this page on a mobile viewport for overflow or console errors'
    ]
  },
  {
    id: 'chrome-devtools',
    name: 'Chrome DevTools',
    publisher: 'Google Chrome',
    category: 'coding',
    group: 'dev',
    desc: 'Google 官方 Chrome DevTools MCP，支持性能追踪、网络抓包、DOM 审查、控制台排错与实拍截图。',
    descEn: 'Official Chrome DevTools MCP for performance traces, network inspection, and debugging.',
    url: 'https://github.com/ChromeDevTools/chrome-devtools-mcp',
    tags: ['mcp', 'group:dev', 'chrome', 'devtools', 'debug'],
    command: 'npx',
    args: ['-y', 'chrome-devtools-mcp@latest'],
    matchTokens: ['chrome-devtools-mcp'],
    examples: [
      '给当前页面录一段性能 Trace，找出阻塞首屏渲染的慢请求',
      '检查页面所有失败的接口响应和控制台异常堆栈'
    ],
    examplesEn: [
      'Record a performance trace and identify slow requests blocking first paint',
      'Inspect failed network responses and console errors on the current page'
    ]
  },
  {
    id: 'context7',
    name: 'Context7',
    publisher: 'Upstash',
    category: 'coding',
    group: 'dev',
    desc: '实时拉取最新版本的第三方开源库与框架官方文档和代码示例，避免模型写出过时 API。',
    descEn: 'Fetches up-to-date, version-specific documentation and code examples for libraries.',
    url: 'https://github.com/upstash/context7',
    tags: ['mcp', 'group:dev', 'docs', 'coding', 'api'],
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp@latest'],
    matchTokens: ['context7'],
    examples: [
      '用 Context7 查一下 React 19 和 Vite 最新版本里推荐的配置写法',
      '查一下 Electron 最新 API 中 WebContentsView 的焦点事件文档'
    ],
    examplesEn: [
      'Look up the latest React 19 and Vite configuration docs via Context7',
      'Check the latest Electron WebContentsView focus event reference'
    ]
  },
  {
    id: 'figma',
    name: 'Figma',
    publisher: 'Figma',
    category: 'creative',
    group: 'dev',
    desc: 'Figma 官方 MCP 服务，直接读取设计稿图层、样式变量与组件结构，高效还原前端代码。',
    descEn: 'Official Figma MCP server to inspect frames, design tokens, and components directly into code.',
    url: 'https://help.figma.com/hc/en-us/articles/32132100833559',
    tags: ['mcp', 'group:dev', 'figma', 'design', 'ui', 'multi-account'],
    mcpUrl: 'https://mcp.figma.com/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'design-team / personal',
    matchTokens: ['mcp.figma.com', 'figma-mcp', 'figma-developer-mcp'],
    examples: [
      '读取这个 Figma 链接里的卡片组件尺寸、圆角和字号并还原为 CSS',
      '对比设计稿和当前页面截图的间距差异'
    ],
    examplesEn: [
      'Extract spacing, radius, and typography tokens from this Figma frame',
      'Compare the Figma frame layout against our current component'
    ]
  },
  {
    id: 'linear',
    name: 'Linear',
    publisher: 'Linear',
    category: 'productivity',
    group: 'dev',
    desc: 'Linear 官方远程 MCP 服务，读写 Issue、项目进度与周期计划；支持按团队/工作区配置多账号。',
    descEn: 'Official Linear remote MCP server for issues, projects, and cycles; supports multiple workspaces.',
    url: 'https://linear.app/docs/mcp',
    tags: ['mcp', 'group:dev', 'linear', 'issues', 'multi-account'],
    mcpUrl: 'https://mcp.linear.app/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'team-a / personal',
    matchTokens: ['mcp.linear.app', 'linear-mcp'],
    examples: [
      '汇总本周指派给我的高优先级 Linear Issue 并按紧急程度排序',
      '把本次修复的提交记录同步更新到对应 Issue 评论里'
    ],
    examplesEn: [
      'Summarize my high-priority Linear issues for this cycle',
      'Post a concise fix summary to the matching Linear issue'
    ]
  },
  {
    id: 'sentry',
    name: 'Sentry',
    publisher: 'Sentry',
    category: 'coding',
    group: 'dev',
    desc: 'Sentry 官方 MCP 服务，拉取线上报错堆栈、影响用户数与 Release 趋势，快速定位根因。',
    descEn: 'Official Sentry MCP server to inspect production errors, stack traces, and release health.',
    url: 'https://docs.sentry.io/product/sentry-mcp/',
    tags: ['mcp', 'group:dev', 'sentry', 'monitoring', 'errors', 'multi-account'],
    mcpUrl: 'https://mcp.sentry.dev/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'prod / staging',
    matchTokens: ['mcp.sentry.dev', 'sentry-mcp'],
    examples: [
      '查看最近 24 小时影响用户最多的 3 个 Sentry 崩溃事件并分析根因',
      '根据这条 Sentry Issue ID 定位到当前仓库的具体源码行'
    ],
    examplesEn: [
      'Analyze the top 3 Sentry issues affecting users in the last 24 hours',
      'Trace this Sentry issue ID back to the exact source file in our repo'
    ]
  },
  {
    id: 'atlassian',
    name: 'Atlassian (Jira & Confluence)',
    publisher: 'Atlassian',
    category: 'productivity',
    group: 'dev',
    desc: 'Atlassian 官方远程 MCP，统一检索和更新 Jira 工单、Confluence 技术文档与冲刺看板。',
    descEn: 'Official Atlassian remote MCP for Jira issues, sprint boards, and Confluence docs.',
    url: 'https://support.atlassian.com/atlassian-rovo-mcp-server/',
    tags: ['mcp', 'group:dev', 'atlassian', 'jira', 'confluence', 'multi-account'],
    mcpUrl: 'https://mcp.atlassian.com/v1/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'company / client',
    matchTokens: ['mcp.atlassian.com', 'atlassian-mcp', 'mcp-atlassian'],
    examples: [
      '查一下当前迭代里阻塞中的 Jira 任务和相关 Confluence 设计文档',
      '基于这次重构方案起草一份 Confluence 技术评审页'
    ],
    examplesEn: [
      'Find blocked Jira tickets in the current sprint and linked Confluence specs',
      'Draft a Confluence design review page for this refactor'
    ]
  },
  {
    id: 'vercel',
    name: 'Vercel',
    publisher: 'Vercel',
    category: 'coding',
    group: 'dev',
    desc: 'Vercel 官方远程 MCP，查看部署状态、构建日志、预览域名与环境变量配置；支持多团队账号。',
    descEn: 'Official Vercel remote MCP for deployments, build logs, and project management.',
    url: 'https://vercel.com/docs/mcp/vercel-mcp',
    tags: ['mcp', 'group:dev', 'vercel', 'deploy', 'frontend', 'multi-account'],
    mcpUrl: 'https://mcp.vercel.com/',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'team / hobby',
    matchTokens: ['mcp.vercel.com', 'vercel-mcp'],
    examples: [
      '检查最近一次 Vercel 构建失败的日志并给出修复建议',
      '列出当前项目的生产与预览部署地址'
    ],
    examplesEn: [
      'Inspect the latest failed Vercel build log and suggest a fix',
      'List production and preview deployment URLs for this project'
    ]
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    publisher: 'Cloudflare',
    category: 'coding',
    group: 'dev',
    desc: 'Cloudflare 官方 MCP 服务，管理 Workers、KV、D1、R2 与文档查询，支持多账号隔离配置。',
    descEn: 'Official Cloudflare MCP server for Workers, KV, D1, R2, and documentation search.',
    url: 'https://github.com/cloudflare/mcp-server-cloudflare',
    tags: ['mcp', 'group:dev', 'cloudflare', 'workers', 'cloud', 'multi-account'],
    mcpUrl: 'https://docs.mcp.cloudflare.com/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'prod / sandbox',
    matchTokens: ['mcp.cloudflare.com', 'mcp-server-cloudflare'],
    examples: [
      '查询 Cloudflare Workers 定时触发器和 D1 绑定的最新写法',
      '检查线上 Worker 的最近错误日志与路由配置'
    ],
    examplesEn: [
      'Look up the latest Cloudflare Workers cron trigger and D1 binding syntax',
      'Inspect recent Worker error logs and route bindings'
    ]
  },
  {
    id: 'stripe',
    name: 'Stripe',
    publisher: 'Stripe',
    category: 'integration',
    group: 'dev',
    desc: 'Stripe 官方 MCP，查询支付订单、订阅状态、账单与开发者文档；支持测试/生产多账号。',
    descEn: 'Official Stripe MCP for payments, subscriptions, invoices, and API documentation.',
    url: 'https://docs.stripe.com/mcp',
    tags: ['mcp', 'group:dev', 'stripe', 'payments', 'billing', 'multi-account'],
    mcpUrl: 'https://mcp.stripe.com/',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'test / live',
    matchTokens: ['mcp.stripe.com', '@stripe/mcp'],
    examples: [
      '排查测试环境最近失败的几笔 Webhook 与 Checkout 会话',
      '查询 Stripe 订阅按量计费接口的推荐集成流程'
    ],
    examplesEn: [
      'Inspect recent failed test-mode Checkout sessions and webhooks',
      'Look up Stripe metered subscription billing integration guidance'
    ]
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    publisher: 'GitLab',
    category: 'coding',
    group: 'dev',
    desc: 'GitLab MCP 服务，支持私有化自建实例与多账号配置，读写 Merge Request、Issue 与流水线。',
    descEn: 'GitLab MCP server supporting self-hosted instances, merge requests, issues, and CI pipelines.',
    url: 'https://github.com/modelcontextprotocol/servers-archived',
    tags: ['mcp', 'group:dev', 'gitlab', 'git', 'ci', 'multi-account'],
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-gitlab'],
    requiredEnv: ['GITLAB_PERSONAL_ACCESS_TOKEN'],
    supportsMultiAccount: true,
    accountLabelHint: 'company-gitlab / personal',
    matchTokens: ['server-gitlab', 'gitlab-mcp'],
    configFields: [
      { key: 'GITLAB_API_URL', label: 'GitLab API 地址（自建实例必填）', labelEn: 'GitLab API URL (for self-hosted)', kind: 'env', placeholder: 'https://gitlab.company.com/api/v4' },
      { key: 'GITLAB_PERSONAL_ACCESS_TOKEN', label: '访问令牌（由 AI 引导安全配置）', labelEn: 'Personal access token (via AI secure flow)', kind: 'secret', required: true }
    ],
    examples: [
      '列出待我审批的 GitLab Merge Request 并总结改动范围',
      '查看最新一条失败流水线的具体报错阶段'
    ],
    examplesEn: [
      'List GitLab merge requests waiting for my review',
      'Check which stage failed in the latest GitLab CI pipeline'
    ]
  },
  {
    id: 'docker',
    name: 'Docker',
    publisher: 'Docker',
    category: 'coding',
    group: 'dev',
    desc: '本地管理 Docker 容器、镜像、日志与 Compose 栈，让 Agent 直接帮你排查容器运行状态。',
    descEn: 'Inspect and manage local Docker containers, images, logs, and Compose stacks.',
    url: 'https://hub.docker.com/mcp',
    tags: ['mcp', 'group:dev', 'docker', 'containers', 'devops'],
    command: 'npx',
    args: ['-y', 'docker-mcp'],
    matchTokens: ['docker-mcp', 'mcp-server-docker'],
    examples: [
      '列出当前正在运行的容器并检查有没有频繁重启的服务',
      '抓取 postgres 容器最近 100 行日志帮我定位连接超时'
    ],
    examplesEn: [
      'List running containers and flag any crash-looping services',
      'Fetch the last 100 log lines from the postgres container'
    ]
  },
  {
    id: 'deepwiki',
    name: 'DeepWiki',
    publisher: 'Devin / Cognition',
    category: 'coding',
    group: 'dev',
    desc: '免登录远程 MCP，秒级读取任意公开 GitHub 开源仓库的架构维基与源码问答。',
    descEn: 'No-auth remote MCP for instant architectural wiki and codebase Q&A on public GitHub repos.',
    url: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp',
    tags: ['mcp', 'group:dev', 'deepwiki', 'docs', 'github'],
    mcpUrl: 'https://mcp.deepwiki.com/mcp',
    matchTokens: ['mcp.deepwiki.com', 'deepwiki'],
    examples: [
      '用 DeepWiki 快速梳理 electron/electron 里 WebContentsView 的实现入口',
      '查一下某个开源项目是如何实现插件热加载的'
    ],
    examplesEn: [
      'Use DeepWiki to map out how a public GitHub repo structures its plugin loader',
      'Ask DeepWiki about the architecture of a dependency repository'
    ]
  },

  // ── 办公与协作 ──────────────────────────────────────────────────
  {
    id: 'notion',
    name: 'Notion',
    publisher: 'Notion',
    category: 'productivity',
    group: 'workspace',
    desc: 'Notion 官方远程 MCP 服务，检索、阅读与更新 Notion 页面和数据库；支持多工作区账号。',
    descEn: 'Official Notion remote MCP server for pages and databases; supports multiple workspaces.',
    url: 'https://developers.notion.com/docs/mcp',
    tags: ['mcp', 'group:workspace', 'notion', 'docs', 'multi-account'],
    mcpUrl: 'https://mcp.notion.com/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'work / personal',
    matchTokens: ['mcp.notion.com', 'notion-mcp'],
    examples: [
      '在我的 Notion 知识库里搜出所有和发布流程相关的页面并汇总要点',
      '把今天会议纪要整理成结构化清单写入指定 Notion 页面'
    ],
    examplesEn: [
      'Search my Notion workspace for release checklists and summarize them',
      'Turn today’s meeting notes into structured action items in Notion'
    ]
  },
  {
    id: 'slack',
    name: 'Slack',
    publisher: 'Slack',
    category: 'productivity',
    group: 'workspace',
    desc: '连接 Slack 工作区频道与消息线程，快速总结讨论结论、检索历史决策或起草回复；支持多工作区。',
    descEn: 'Connect Slack channels and threads to summarize discussions and draft replies; supports multiple workspaces.',
    url: 'https://docs.slack.dev/ai/mcp-server/',
    tags: ['mcp', 'group:workspace', 'slack', 'chat', 'team', 'multi-account'],
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-slack'],
    requiredEnv: ['SLACK_BOT_TOKEN', 'SLACK_TEAM_ID'],
    supportsMultiAccount: true,
    accountLabelHint: 'company / community',
    matchTokens: ['server-slack', 'slack-mcp', 'mcp.slack.com'],
    configFields: [
      { key: 'SLACK_TEAM_ID', label: '工作区 Team ID', labelEn: 'Workspace Team ID', kind: 'env', placeholder: 'T01234567' },
      { key: 'SLACK_BOT_TOKEN', label: 'Bot Token（由 AI 安全引导配置）', labelEn: 'Bot Token (via AI secure flow)', kind: 'secret', required: true }
    ],
    examples: [
      '总结 #engineering 频道今天讨论的关键结论和待办事项',
      '找出上周关于版本延期决策的那条 Slack 讨论串'
    ],
    examplesEn: [
      'Summarize key decisions and action items from #engineering today',
      'Find last week’s thread about the release timeline decision'
    ]
  },
  {
    id: 'feishu',
    name: '飞书 / Lark',
    publisher: 'Feishu / Lark',
    category: 'productivity',
    group: 'workspace',
    desc: '飞书开放平台官方 MCP，读写飞书云文档、多维表格、知识库与群消息；支持多租户账号。',
    descEn: 'Official Feishu / Lark Open Platform MCP for Docs, Bitable, Wiki, and messaging.',
    url: 'https://github.com/larksuite/lark-openapi-mcp',
    tags: ['mcp', 'group:workspace', 'feishu', 'lark', 'docs', 'multi-account'],
    command: 'npx',
    args: ['-y', '@larksuiteoapi/lark-mcp', 'mcp'],
    requiredEnv: ['LARK_APP_ID', 'LARK_APP_SECRET'],
    supportsMultiAccount: true,
    accountLabelHint: 'company / personal',
    matchTokens: ['lark-mcp', 'feishu-mcp', '@larksuiteoapi/lark-mcp'],
    configFields: [
      { key: 'LARK_APP_ID', label: '飞书应用 App ID', labelEn: 'Feishu App ID', kind: 'env', placeholder: 'cli_xxxxxxxxxx' },
      { key: 'LARK_APP_SECRET', label: '飞书应用 App Secret（安全凭据流程）', labelEn: 'App Secret (secure auth flow)', kind: 'secret', required: true }
    ],
    examples: [
      '读取这篇飞书云文档并提取出所有待确认的需求点',
      '查询项目进度多维表格里本周未完成的任务'
    ],
    examplesEn: [
      'Read this Feishu doc and extract open requirements',
      'Query unfinished tasks from our project Bitable'
    ]
  },
  {
    id: 'gmail',
    name: 'Gmail',
    publisher: 'Google',
    category: 'productivity',
    group: 'workspace',
    desc: '检索、汇总邮件往来、提取待跟进事项并起草回复草稿；支持工作与个人多邮箱账号。',
    descEn: 'Search inbox threads, summarize conversations, and draft email replies; supports multiple accounts.',
    url: 'https://github.com/GongRzhe/Gmail-MCP-Server',
    tags: ['mcp', 'group:workspace', 'gmail', 'email', 'google', 'multi-account'],
    command: 'npx',
    args: ['-y', '@gongrzhe/server-gmail-autoauth-mcp'],
    supportsMultiAccount: true,
    accountLabelHint: 'work / personal',
    matchTokens: ['gmail', 'gmail-autoauth-mcp'],
    examples: [
      '汇总收件箱里今天需要我优先回复的邮件并列出要点',
      '根据这封客户邮件起草一封礼貌且清晰的跟进草稿'
    ],
    examplesEn: [
      'Summarize today’s inbox messages that need my reply',
      'Draft a clear, polite follow-up reply to this customer thread'
    ]
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    publisher: 'Google',
    category: 'productivity',
    group: 'workspace',
    desc: '查看每日日程、排查空闲时段、创建会议邀请与专注时间块；支持工作/个人多日历账号。',
    descEn: 'Check schedules, find open slots, and manage calendar events across accounts.',
    url: 'https://github.com/nspady/google-calendar-mcp',
    tags: ['mcp', 'group:workspace', 'google-calendar', 'calendar', 'google', 'multi-account'],
    command: 'npx',
    args: ['-y', '@cocal/google-calendar-mcp'],
    supportsMultiAccount: true,
    accountLabelHint: 'work / personal',
    matchTokens: ['google-calendar-mcp', 'calendar-mcp'],
    examples: [
      '看看我明后两天有哪些空闲时段可以安排 1 小时评审会',
      '把今天下午的日程整理成一份简明时间表'
    ],
    examplesEn: [
      'Find a 1-hour open slot across tomorrow and the day after',
      'Summarize my afternoon schedule and meeting prep notes'
    ]
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    publisher: 'Google',
    category: 'productivity',
    group: 'workspace',
    desc: '检索与阅读 Google Drive 云端文件、文档和表格，便于跨资料整理与写作；支持多账号。',
    descEn: 'Search and read Google Drive files, Docs, and Sheets across connected accounts.',
    url: 'https://github.com/modelcontextprotocol/servers-archived',
    tags: ['mcp', 'group:workspace', 'google-drive', 'drive', 'google', 'multi-account'],
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-gdrive'],
    supportsMultiAccount: true,
    accountLabelHint: 'work / personal',
    matchTokens: ['server-gdrive', 'gdrive-mcp', 'google-drive-mcp'],
    examples: [
      '在 Google Drive 里找出最近一版产品规划文档并总结核心变更',
      '搜索包含季度复盘数据的云端表格'
    ],
    examplesEn: [
      'Find the latest product roadmap doc in Drive and summarize changes',
      'Search Drive for quarterly review spreadsheets'
    ]
  },
  {
    id: 'obsidian',
    name: 'Obsidian',
    publisher: 'Obsidian',
    category: 'productivity',
    group: 'workspace',
    desc: '连接本地 Obsidian 笔记库，按双链、标签与全文检索笔记并安全写入结构化沉淀；支持多 Vault。',
    descEn: 'Search, read, and update local Obsidian vaults with links and frontmatter; supports multiple vaults.',
    url: 'https://github.com/MarkusPfundstein/mcp-obsidian',
    tags: ['mcp', 'group:workspace', 'obsidian', 'notes', 'knowledge', 'multi-account'],
    command: 'npx',
    args: ['-y', 'mcp-obsidian'],
    supportsMultiAccount: true,
    accountLabelHint: 'work-vault / personal-vault',
    matchTokens: ['mcp-obsidian', 'obsidian-mcp'],
    configFields: [
      { key: 'VAULT_PATH', label: 'Obsidian Vault 本地路径', labelEn: 'Obsidian vault folder path', kind: 'path', placeholder: 'D:\\Notes\\MainVault', required: true }
    ],
    examples: [
      '在我的 Obsidian 笔记库里找出关于架构取舍的历史笔记并整理时间线',
      '把今天的研究结论写成一篇带标签和双链的 Markdown 笔记'
    ],
    examplesEn: [
      'Find notes about architecture decisions in my Obsidian vault',
      'Save today’s research summary as a tagged Markdown note in Obsidian'
    ]
  },
  {
    id: 'canva',
    name: 'Canva',
    publisher: 'Canva',
    category: 'creative',
    group: 'workspace',
    desc: 'Canva 官方远程 MCP，检索设计模板、编辑演示文稿与导出素材；支持多品牌团队账号。',
    descEn: 'Official Canva remote MCP to search, create, and export designs across brand workspaces.',
    url: 'https://www.canva.dev/docs/connect/mcp/',
    tags: ['mcp', 'group:workspace', 'canva', 'design', 'slides', 'multi-account'],
    mcpUrl: 'https://mcp.canva.com/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'brand / personal',
    matchTokens: ['mcp.canva.com', 'canva-mcp'],
    examples: [
      '列出我最近编辑的 Canva 海报与演示文稿设计',
      '按品牌色风格帮我生成一份产品发布介绍页大纲'
    ],
    examplesEn: [
      'List my recent Canva presentations and poster designs',
      'Search Canva designs matching our product launch campaign'
    ]
  },
  {
    id: 'airtable',
    name: 'Airtable',
    publisher: 'Airtable',
    category: 'productivity',
    group: 'workspace',
    desc: '读取和更新 Airtable Base、数据表与视图记录，适合轻量 CRM、内容排期与项目管理。',
    descEn: 'Query and update Airtable bases, tables, and structured records for CRM and tracking.',
    url: 'https://github.com/domdomegg/airtable-mcp-server',
    tags: ['mcp', 'group:workspace', 'airtable', 'table', 'crm', 'multi-account'],
    command: 'npx',
    args: ['-y', 'airtable-mcp-server'],
    requiredEnv: ['AIRTABLE_API_KEY'],
    supportsMultiAccount: true,
    accountLabelHint: 'ops / marketing',
    matchTokens: ['airtable-mcp-server', 'airtable-mcp'],
    configFields: [
      { key: 'AIRTABLE_API_KEY', label: 'Airtable 访问令牌（安全凭据流程）', labelEn: 'Airtable API token (secure flow)', kind: 'secret', required: true }
    ],
    examples: [
      '查询内容排期表里下周待发布的条目并检查缺失字段',
      '把新收集的客户反馈整理录入到对应 Airtable 数据表'
    ],
    examplesEn: [
      'List upcoming items in our content calendar table for next week',
      'Log structured user feedback rows into the Airtable tracker'
    ]
  },
  {
    id: 'todoist',
    name: 'Todoist',
    publisher: 'Todoist',
    category: 'productivity',
    group: 'workspace',
    desc: '管理 Todoist 待办任务、项目分组与截止提醒，直接在对话里拆解计划并同步清单。',
    descEn: 'Manage Todoist tasks, projects, and due dates directly from conversation.',
    url: 'https://github.com/abhiz123/todoist-mcp-server',
    tags: ['mcp', 'group:workspace', 'todoist', 'tasks', 'todo'],
    command: 'npx',
    args: ['-y', '@abhiz123/todoist-mcp-server'],
    requiredEnv: ['TODOIST_API_TOKEN'],
    matchTokens: ['todoist-mcp'],
    configFields: [
      { key: 'TODOIST_API_TOKEN', label: 'Todoist API Token（安全凭据流程）', labelEn: 'Todoist API Token (secure flow)', kind: 'secret', required: true }
    ],
    examples: [
      '汇总今天和已逾期的 Todoist 任务并帮我排一下优先级',
      '把这份上线检查清单批量添加到 Todoist 项目里'
    ],
    examplesEn: [
      'Review today’s and overdue Todoist tasks and prioritize them',
      'Add this launch checklist as tasks in Todoist'
    ]
  },

  // ── 数据与数据库 ────────────────────────────────────────────────
  {
    id: 'postgres',
    name: 'PostgreSQL',
    publisher: 'PostgreSQL / MCP',
    category: 'coding',
    group: 'data',
    desc: '只读查询 PostgreSQL 表结构与数据，适合排查线上/测试库问题；支持为不同环境建多个实例。',
    descEn: 'Read-only PostgreSQL schema & query MCP; supports separate instances per environment.',
    url: 'https://github.com/modelcontextprotocol/servers-archived',
    tags: ['mcp', 'group:data', 'postgres', 'sql', 'database', 'multi-account'],
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres'],
    supportsMultiAccount: true,
    accountLabelHint: 'dev / staging',
    matchTokens: ['server-postgres', 'postgres-mcp'],
    configFields: [
      { key: 'PGHOST', label: '数据库主机与库名说明（非密钥）', labelEn: 'Database host/db note (non-secret)', kind: 'text', placeholder: 'localhost:5432/mydb' },
      { key: 'DATABASE_URL', label: '连接串凭据（安装时由 AI 用私密方式配置）', labelEn: 'Connection secret (configured securely via AI)', kind: 'secret', required: true }
    ],
    examples: [
      '查看 orders 表索引与最近 7 天异常状态订单分布',
      '分析这条慢 SQL 的执行计划并给出索引优化建议'
    ],
    examplesEn: [
      'Inspect the orders table schema and check anomalous statuses over the last 7 days',
      'Explain this slow SQL query plan and recommend an index'
    ]
  },
  {
    id: 'supabase',
    name: 'Supabase',
    publisher: 'Supabase',
    category: 'coding',
    group: 'data',
    desc: 'Supabase 官方 MCP 服务，管理数据库迁移、Edge Functions、认证策略与表结构；支持多项目。',
    descEn: 'Official Supabase MCP server for Postgres migrations, Edge Functions, auth, and logs.',
    url: 'https://supabase.com/docs/guides/getting-started/mcp',
    tags: ['mcp', 'group:data', 'supabase', 'postgres', 'backend', 'multi-account'],
    mcpUrl: 'https://mcp.supabase.com/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'prod / dev',
    matchTokens: ['mcp.supabase.com', '@supabase/mcp-server-supabase'],
    examples: [
      '列出当前 Supabase 项目的表结构和 RLS 安全策略',
      '帮我写一份新增字段的 migration SQL 并在 dev 环境校验'
    ],
    examplesEn: [
      'List tables and audit RLS policies in my Supabase project',
      'Draft a migration SQL and verify it against the dev database'
    ]
  },
  {
    id: 'sqlite',
    name: 'SQLite',
    publisher: 'SQLite / MCP',
    category: 'coding',
    group: 'data',
    desc: '直接探查本地 SQLite 数据库文件，分析表结构、统计指标与数据异常；支持同时挂多个库文件。',
    descEn: 'Inspect and query local SQLite database files with schema exploration; supports multiple DB files.',
    url: 'https://github.com/modelcontextprotocol/servers-archived',
    tags: ['mcp', 'group:data', 'sqlite', 'sql', 'database', 'multi-account'],
    command: 'uvx',
    args: ['mcp-server-sqlite'],
    supportsMultiAccount: true,
    accountLabelHint: 'local-app / analytics',
    matchTokens: ['mcp-server-sqlite', 'sqlite-mcp'],
    configFields: [
      { key: '--db-path', label: 'SQLite 数据库文件路径', labelEn: 'SQLite database file path', kind: 'path', placeholder: './data/app.db', required: true }
    ],
    examples: [
      '列出这个本地 SQLite 库里所有表和行数统计',
      '帮我检查缓存表里有没有过期未清理的孤儿记录'
    ],
    examplesEn: [
      'List all tables and row counts in this local SQLite file',
      'Check for orphaned or expired records in the cache table'
    ]
  },
  {
    id: 'redis',
    name: 'Redis',
    publisher: 'Redis',
    category: 'coding',
    group: 'data',
    desc: 'Redis 官方 MCP 服务，检索键空间、TTL 过期策略、哈希/流数据与内存占用；支持多环境实例。',
    descEn: 'Official Redis MCP server for keyspace inspection, TTLs, streams, and cache diagnostics.',
    url: 'https://github.com/redis/mcp-redis',
    tags: ['mcp', 'group:data', 'redis', 'cache', 'database', 'multi-account'],
    command: 'uvx',
    args: ['--from', 'redis-mcp-server@latest', 'redis-mcp-server'],
    supportsMultiAccount: true,
    accountLabelHint: 'local / staging',
    matchTokens: ['redis-mcp-server', 'mcp-redis'],
    configFields: [
      { key: 'REDIS_HOST', label: 'Redis 主机地址（非密钥）', labelEn: 'Redis host (non-secret)', kind: 'env', placeholder: '127.0.0.1:6379' },
      { key: 'REDIS_PWD', label: '访问密码（安全凭据流程）', labelEn: 'Redis password (secure flow)', kind: 'secret' }
    ],
    examples: [
      '扫描前缀为 session: 的键数量并检查是否存在未设过期时间的键',
      '排查当前 Redis 内存占用最高的前缀模式'
    ],
    examplesEn: [
      'Count keys under session:* and spot any missing TTLs',
      'Identify key prefixes consuming the most Redis memory'
    ]
  },
  {
    id: 'mongodb',
    name: 'MongoDB',
    publisher: 'MongoDB',
    category: 'coding',
    group: 'data',
    desc: 'MongoDB 官方 MCP 服务，探索集合 Schema、执行聚合查询与排查索引效率；支持多集群配置。',
    descEn: 'Official MongoDB MCP server for collection schemas, aggregation queries, and Atlas management.',
    url: 'https://github.com/mongodb-js/mongodb-mcp-server',
    tags: ['mcp', 'group:data', 'mongodb', 'nosql', 'database', 'multi-account'],
    command: 'npx',
    args: ['-y', 'mongodb-mcp-server'],
    supportsMultiAccount: true,
    accountLabelHint: 'dev / atlas-staging',
    matchTokens: ['mongodb-mcp-server'],
    configFields: [
      { key: 'MDB_MCP_CONNECTION_STRING', label: 'MongoDB 连接串（由 AI 安全配置）', labelEn: 'MongoDB connection string (secure flow)', kind: 'secret', required: true }
    ],
    examples: [
      '抽样分析 users 集合的字段结构并检查缺失索引',
      '按天聚合统计最近 14 天的活跃事件数'
    ],
    examplesEn: [
      'Inspect collection schemas and missing indexes on users',
      'Run a 14-day daily active events aggregation'
    ]
  },
  {
    id: 'neon',
    name: 'Neon',
    publisher: 'Neon',
    category: 'coding',
    group: 'data',
    desc: 'Neon 官方远程 MCP，管理 Serverless Postgres 分支、数据库迁移与性能诊断；支持多账号。',
    descEn: 'Official Neon remote MCP for Serverless Postgres branches, migrations, and SQL tuning.',
    url: 'https://neon.com/docs/ai/neon-mcp-server',
    tags: ['mcp', 'group:data', 'neon', 'postgres', 'serverless', 'multi-account'],
    mcpUrl: 'https://mcp.neon.tech/mcp',
    oauth: true,
    supportsMultiAccount: true,
    accountLabelHint: 'prod / preview',
    matchTokens: ['mcp.neon.tech', '@neondatabase/mcp-server-neon'],
    examples: [
      '创建一个临时预览分支用于安全测试本次表结构迁移',
      '列出 Neon 项目里最耗时的前 5 条 SQL 查询'
    ],
    examplesEn: [
      'Create a temporary Neon branch to test this schema migration safely',
      'List the top 5 slowest SQL queries in this Neon project'
    ]
  },

  // ── 搜索与网页 ──────────────────────────────────────────────────
  {
    id: 'fetch',
    name: 'Fetch',
    publisher: 'Model Context Protocol',
    category: 'productivity',
    group: 'search',
    desc: 'MCP 官方网页抓取服务，将公开网页干净地转为 Markdown 供模型阅读，免 API Key。',
    descEn: 'Official MCP server that fetches web pages and converts them to clean Markdown.',
    url: 'https://github.com/modelcontextprotocol/servers',
    tags: ['mcp', 'group:search', 'web', 'fetch', 'markdown'],
    command: 'uvx',
    args: ['mcp-server-fetch'],
    matchTokens: ['mcp-server-fetch'],
    examples: [
      '抓取这篇官方文档并提取核心参数表和注意事项',
      '对比这两篇 Release Notes 里的破坏性变更'
    ],
    examplesEn: [
      'Fetch this documentation URL and extract key options and caveats',
      'Compare breaking changes across these two release note pages'
    ]
  },
  {
    id: 'tavily',
    name: 'Tavily Search',
    publisher: 'Tavily',
    category: 'productivity',
    group: 'search',
    desc: '面向 AI Agent 优化的实时联网搜索与深度抽取服务，返回高信噪比结构化网页摘录。',
    descEn: 'AI-native real-time web search and content extraction optimized for research agents.',
    url: 'https://docs.tavily.com/documentation/mcp',
    tags: ['mcp', 'group:search', 'tavily', 'search', 'web'],
    command: 'npx',
    args: ['-y', 'tavily-mcp@latest'],
    requiredEnv: ['TAVILY_API_KEY'],
    matchTokens: ['tavily-mcp', 'mcp.tavily.com'],
    configFields: [
      { key: 'TAVILY_API_KEY', label: 'Tavily API Key（安全凭据流程）', labelEn: 'Tavily API Key (secure flow)', kind: 'secret', required: true }
    ],
    examples: [
      '联网调研主流开源桌面 Agent 客户端的插件安全模型并附来源链接',
      '查一下这个库最新版本是否修复了 Windows 路径编码问题'
    ],
    examplesEn: [
      'Research plugin sandboxing patterns across open-source desktop agents with citations',
      'Check if the latest release of this library fixed the Windows path bug'
    ]
  },
  {
    id: 'exa',
    name: 'Exa Search',
    publisher: 'Exa',
    category: 'productivity',
    group: 'search',
    desc: '语义级网页、论文与开源代码搜索 MCP，擅长找一手技术博客、基准评测与小众资料。',
    descEn: 'Semantic web, paper, and code search MCP great for primary technical posts and research.',
    url: 'https://docs.exa.ai/reference/exa-mcp',
    tags: ['mcp', 'group:search', 'exa', 'search', 'research'],
    mcpUrl: 'https://mcp.exa.ai/mcp',
    matchTokens: ['mcp.exa.ai', 'exa-mcp-server'],
    examples: [
      '用 Exa 搜索最近半年关于 MCP 权限与多账号隔离的深度工程文章',
      '查找同领域的竞品开源实现并比较优缺点'
    ],
    examplesEn: [
      'Find recent deep engineering posts on MCP permissions and multi-account design',
      'Search for open-source reference implementations in this space'
    ]
  },
  {
    id: 'brave-search',
    name: 'Brave Search',
    publisher: 'Brave',
    category: 'productivity',
    group: 'search',
    desc: '独立索引的 Brave 网页与本地商户搜索 MCP，注重隐私且响应快。',
    descEn: 'Privacy-focused web and local search powered by the independent Brave Search index.',
    url: 'https://github.com/brave/brave-search-mcp-server',
    tags: ['mcp', 'group:search', 'brave', 'search', 'web'],
    command: 'npx',
    args: ['-y', '@brave/brave-search-mcp-server'],
    requiredEnv: ['BRAVE_API_KEY'],
    matchTokens: ['brave-search-mcp-server', 'server-brave-search'],
    configFields: [
      { key: 'BRAVE_API_KEY', label: 'Brave Search API Key（安全凭据流程）', labelEn: 'Brave Search API Key (secure flow)', kind: 'secret', required: true }
    ],
    examples: [
      '用 Brave Search 检索这个错误码在社区里的真实排障讨论',
      '对比几个云服务商最新的免费额度说明'
    ],
    examplesEn: [
      'Search community threads for this exact error code',
      'Compare current free-tier limits across these cloud providers'
    ]
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    publisher: 'Firecrawl',
    category: 'productivity',
    group: 'search',
    desc: '强力动态网页抓取、整站文档爬取与结构化数据抽取 MCP，能处理 JS 渲染站点。',
    descEn: 'JavaScript-capable web scraping, site crawling, and structured extraction MCP.',
    url: 'https://docs.firecrawl.dev/mcp-server',
    tags: ['mcp', 'group:search', 'firecrawl', 'crawl', 'scraping'],
    command: 'npx',
    args: ['-y', 'firecrawl-mcp'],
    requiredEnv: ['FIRECRAWL_API_KEY'],
    matchTokens: ['firecrawl-mcp'],
    configFields: [
      { key: 'FIRECRAWL_API_KEY', label: 'Firecrawl API Key（安全凭据流程）', labelEn: 'Firecrawl API Key (secure flow)', kind: 'secret', required: true }
    ],
    examples: [
      '把这套需要 JS 渲染的在线文档抓取整理成干净的本地参考摘要',
      '从这个定价页面里提取结构化的套餐对比表'
    ],
    examplesEn: [
      'Crawl this JS-rendered docs section into a clean structured summary',
      'Extract a structured pricing comparison table from this page'
    ]
  },

  // ── 本地与思维工具 ──────────────────────────────────────────────
  {
    id: 'filesystem',
    name: 'Filesystem',
    publisher: 'Model Context Protocol',
    category: 'productivity',
    group: 'local',
    desc: 'MCP 官方受限目录文件系统服务，按显式白名单路径安全读写文件；可按目录建多个实例。',
    descEn: 'Official MCP server for scoped file operations; supports separate instances per folder.',
    url: 'https://github.com/modelcontextprotocol/servers',
    tags: ['mcp', 'group:local', 'files', 'local', 'multi-account'],
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
    supportsMultiAccount: true,
    accountLabelHint: 'docs / notes',
    matchTokens: ['server-filesystem'],
    configFields: [
      { key: 'allowedDir', label: '允许访问的目录路径', labelEn: 'Allowed directory path', kind: 'path', placeholder: 'D:\\Notes', required: true }
    ],
    examples: [
      '在授权的资料目录里找出所有合同 PDF 并按年份整理清单',
      '批量检查归档文件夹里的重复文件名'
    ],
    examplesEn: [
      'List all contract files in the authorized folder grouped by year',
      'Scan the archive directory for duplicate filenames'
    ]
  },
  {
    id: 'memory',
    name: 'Memory (Knowledge Graph)',
    publisher: 'Model Context Protocol',
    category: 'productivity',
    group: 'local',
    desc: 'MCP 官方本地知识图谱服务，显式按实体与关系保存可审查的结构化笔记；支持分项目多份图谱。',
    descEn: 'Official MCP local knowledge graph server; supports separate graph files per profile.',
    url: 'https://github.com/modelcontextprotocol/servers',
    tags: ['mcp', 'group:local', 'memory', 'graph', 'notes', 'multi-account'],
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
    supportsMultiAccount: true,
    accountLabelHint: 'work / research',
    matchTokens: ['server-memory'],
    configFields: [
      { key: 'MEMORY_FILE_PATH', label: '图谱数据文件路径（可选）', labelEn: 'Memory file path (optional)', kind: 'path', placeholder: '~/.inkstone/memory-work.json' }
    ],
    examples: [
      '把我们确认的项目架构约束记录到知识图谱，方便后续会话检索',
      '查询知识图谱中与当前客户相关的历史约定'
    ],
    examplesEn: [
      'Record our confirmed architecture constraints in the knowledge graph',
      'Query prior decisions linked to this project in memory'
    ]
  },
  {
    id: 'sequential-thinking',
    name: 'Sequential Thinking',
    publisher: 'Model Context Protocol',
    category: 'productivity',
    group: 'local',
    desc: 'MCP 官方结构化分步推理工具，帮助模型拆解复杂架构设计、多约束决策与疑难排错。',
    descEn: 'Official MCP server for structured, reflective multi-step problem solving.',
    url: 'https://github.com/modelcontextprotocol/servers',
    tags: ['mcp', 'group:local', 'reasoning', 'planning'],
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
    matchTokens: ['server-sequential-thinking'],
    examples: [
      '用分步推演梳理这套多端同步方案的边界条件与冲突解决策略',
      '逐步排查这个偶发死锁问题的所有可能触发路径'
    ],
    examplesEn: [
      'Walk step-by-step through edge cases in our sync conflict design',
      'Systematically trace every path that could trigger this intermittent deadlock'
    ]
  },
  {
    id: 'markitdown',
    name: 'MarkItDown',
    publisher: 'Microsoft',
    category: 'productivity',
    group: 'local',
    desc: '微软官方多格式文档转 Markdown MCP，高保真解析 PDF、Word、PPT、Excel 与网页内容。',
    descEn: 'Official Microsoft MCP to convert PDF, Word, PowerPoint, Excel, and HTML into clean Markdown.',
    url: 'https://github.com/microsoft/markitdown',
    tags: ['mcp', 'group:local', 'markitdown', 'pdf', 'office', 'markdown'],
    command: 'uvx',
    args: ['markitdown-mcp'],
    matchTokens: ['markitdown-mcp'],
    examples: [
      '把这份 40 页的招标 PDF 转成干净的 Markdown 并提炼关键条款',
      '将多张 Excel 报价表转成 Markdown 对比差异'
    ],
    examplesEn: [
      'Convert this 40-page PDF into clean Markdown and extract key clauses',
      'Convert these Excel sheets into Markdown for side-by-side comparison'
    ]
  }
]

export function curatedMcpMatchTokens(): Set<string> {
  const tokens = new Set<string>()
  for (const item of CURATED_MCPS) {
    tokens.add(item.id.toLowerCase())
    tokens.add(item.name.toLowerCase())
    if (item.mcpUrl) tokens.add(item.mcpUrl.toLowerCase().replace(/\/+$/, ''))
    for (const tok of item.matchTokens ?? []) tokens.add(tok.toLowerCase())
  }
  return tokens
}

const REGISTRY_SPAM_PATTERN =
  /\b(?:hvac|heat\s*pump|space\s*heater|air\s*conditioner|dehumidifier|rebates?|quote\s*check|diesel\s*heater|mini\s*split|btu\/seer|compare\.ac|ac\.compare|casino|sports?\s*betting|forex\s*signal|promo\s*code|coupons?|seo\s*backlink|academy\s*run\s*by\s*agents)\b/i

export interface RegistryCandidateLike {
  candidateId: string
  title: string
  summary: string
  publisher?: string
  version?: string
  repository?: string
  remoteUrl?: string
  sourceUrls: string[]
  localPackage?: { registryType?: string; identifier: string; version?: string; requiredEnv?: string[] }
}

/** 识别 MCP Registry 中的垃圾广告、SEO 堆砌条目 */
export function isRegistrySpamCandidate(candidate: RegistryCandidateLike): boolean {
  const title = candidate.title.trim()
  const summary = candidate.summary.trim()
  const combined = `${title} ${summary} ${candidate.publisher ?? ''} ${candidate.remoteUrl ?? ''}`
  if (REGISTRY_SPAM_PATTERN.test(combined)) return true
  if (title.length > 52 && (title.match(/,/g)?.length ?? 0) >= 2) return true
  if (summary.length < 12) return true
  return false
}

function registryNamespaceKey(candidate: RegistryCandidateLike): string {
  const pub = (candidate.publisher ?? '').trim().toLowerCase()
  if (pub) {
    const firstSeg = pub.split('/')[0] ?? pub
    const parts = firstSeg.split('.').filter(Boolean)
    return parts.length >= 2 ? `${parts[0]}.${parts[1]}` : firstSeg
  }
  if (candidate.remoteUrl) {
    try { return new URL(candidate.remoteUrl).hostname.toLowerCase() } catch {}
  }
  return candidate.title.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 24)
}

function registryServerKey(candidate: RegistryCandidateLike): string {
  const idBase = candidate.candidateId.replace(/@[0-9][^\s]*$/, '').toLowerCase()
  if (idBase) return idBase
  return `${(candidate.publisher ?? '').toLowerCase()}:${candidate.title.toLowerCase()}`
}

/** 对 MCP Registry 结果去重（按服务名折叠多版本）、过滤广告并限制单域名刷屏 */
export function filterRegistryCandidates<T extends RegistryCandidateLike>(
  candidates: readonly T[],
  opts: { browseMode: boolean }
): T[] {
  const curatedTokens = curatedMcpMatchTokens()
  const seenServer = new Set<string>()
  const seenTitle = new Set<string>()
  const namespaceCount = new Map<string, number>()
  const out: T[] = []

  for (const cand of candidates) {
    if (isRegistrySpamCandidate(cand)) continue

    const normTitle = cand.title.trim().toLowerCase()
    const normRemote = (cand.remoteUrl ?? '').trim().toLowerCase().replace(/\/+$/, '')
    const normPkg = (cand.localPackage?.identifier ?? '').trim().toLowerCase()
    if (
      curatedTokens.has(normTitle) ||
      (normRemote && curatedTokens.has(normRemote)) ||
      (normPkg && curatedTokens.has(normPkg))
    ) {
      continue
    }

    const serverKey = registryServerKey(cand)
    if (seenServer.has(serverKey) || seenTitle.has(normTitle)) continue
    seenServer.add(serverKey)
    seenTitle.add(normTitle)

    const ns = registryNamespaceKey(cand)
    const maxPerNs = opts.browseMode ? 1 : 2
    const used = namespaceCount.get(ns) ?? 0
    if (used >= maxPerNs) continue
    if (opts.browseMode && !cand.repository && cand.localPackage?.registryType !== 'npm') continue

    namespaceCount.set(ns, used + 1)
    out.push(cand)
  }
  return out
}

export function curatedMcpMarketItems(
  lang: string,
  installedServices: readonly { name: string; scope: 'global' | 'project'; enabled: boolean; connection: string; transport: 'stdio' | 'http' }[]
): MarketItem[] {
  const en = lang === 'en-US'
  return CURATED_MCPS.map((item) => {
    const spec = {
      name: item.id,
      transport: item.mcpUrl ? 'http' as const : 'stdio' as const,
      ...(item.mcpUrl ? { url: item.mcpUrl } : { command: item.command, args: item.args }),
      ...(item.oauth ? { oauth: true } : {}),
      ...(item.requiredEnv ? { requiredEnv: item.requiredEnv } : {}),
      ...(item.supportsMultiAccount ? { supportsMultiAccount: true } : {}),
      ...(item.accountLabelHint ? { accountLabelHint: item.accountLabelHint } : {}),
      ...(item.configFields ? { configFields: item.configFields } : {}),
      ...(item.matchTokens ? { matchTokens: item.matchTokens } : {})
    }
    const matched: MarketMcpInstance[] = installedServices
      .filter((svc) => mcpMatchesSpec(svc, spec))
      .map((svc) => ({ id: svc.name, scope: svc.scope, enabled: svc.enabled, connection: svc.connection }))
    const examples = en ? (item.examplesEn ?? item.examples) : item.examples
    return {
      id: `curated:mcp:${item.id}`,
      kind: 'mcp',
      origin: 'official',
      trust: 'curated',
      category: item.category,
      name: item.name,
      version: '',
      desc: en ? item.descEn : item.desc,
      publisher: item.publisher,
      url: item.url,
      tags: item.tags,
      ...(examples?.length ? { examples } : {}),
      ...(item.requiredEnv?.length
        ? { prerequisites: [{ label: en ? `Requires auth/env: ${item.requiredEnv.join(', ')}` : `需配置鉴权/环境：${item.requiredEnv.join(', ')}` }] }
        : {}),
      installed: matched.length > 0,
      enabled: matched.some((m) => m.enabled),
      ...(matched.length > 0 ? { matchedInstances: matched } : {}),
      scope: 'user',
      actionTarget: { type: 'mcp', spec }
    }
  })
}
