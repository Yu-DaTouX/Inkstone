import type { Capability } from '../../shared/capabilities'
import { dedupeCapabilities } from '../../shared/capabilities'
import { mcpToolCapabilityId } from '../../shared/mcp'
import { skillsFromCommands, type RawSkillCommand, type SkillRecord } from './skill-service'

function builtin(
  id: string,
  title: string,
  description: string,
  effect: Capability['effect'],
  location: string
): Capability {
  return {
    id: `builtin:${id}`,
    kind: 'builtin',
    title,
    description,
    source: { owner: 'yan', location },
    availability: 'ready',
    effect
  }
}

export const BUILTIN_CAPABILITIES: readonly Capability[] = [
  builtin(
    'tasks.apply',
    '任务计划',
    '登记 / 更新本会话的待办清单，把多步工作变成用户可见的进度（items 写一次，advance 进下一步，done / start 处理乱序）；会话提供 todos 工具时直接用工具，命令仅作兼容入口。',
    'write',
    'yan tasks apply --request-file <file>'
  ),
  builtin(
    'subagent.start',
    '委派子代理',
    '用户要求委派、任务可独立并行、需隔离上下文或使用其他模型时派发，优先续派。启动返回 ID，模型可选。普通写入型子代理默认在当前目录；已有写入型子代理时自动进 worktree，也可显式指定隔离。',
    'external-action',
    'yan subagent start --task <text> [--model <provider/model>] [--thinking off|minimal|low|medium|high|xhigh|max] [--images <img1,img3|path>]'
  ),
  builtin(
    'subagent.models',
    '子代理可选模型',
    '只读：列出可派给子代理的已登录模型；--query 预先核对 start --model 会命中哪个完整名称或是否有歧义，不会派出子代理。选模型时先用它，不要靠反复 start 试错。',
    'read',
    'yan subagent models [--query <模型名>]'
  ),
  builtin(
    'subagent.list',
    '子代理列表',
    '列出本会话派出的子代理、状态、最近活动及可用内存估算。',
    'read',
    'yan subagent list'
  ),
  builtin(
    'subagent.get',
    '子代理结果',
    '读取某个子代理当前的状态、最终消息与改动文件；运行中给出最近几句叙述作进展，不用拉完整过程；要完整过程加 --transcript。',
    'read',
    'yan subagent get --id <id> [--final]'
  ),
  builtin(
    'subagent.send',
    '向子代理追加信息',
    '向本会话派出的子代理发信息：运行中用于补充或纠偏（默认当前工具结束后送达，follow-up 等它做完原任务）；已结束且可续派的按原会话续接，先查 get 的 resumable。',
    'external-action',
    'yan subagent send --id <id> --message <text> [--mode steer|follow-up] [--images <img1,img3|path>]'
  ),
  builtin(
    'subagent.merge',
    '合并子代理改动',
    'worktree 子代理的改动由你审阅处置：合并是把它的补丁应用到当前项目目录；冲突时会报错并保留工作树，可用 subagent send 让它继续解决。',
    'external-action',
    'yan subagent merge --id <id>'
  ),
  builtin(
    'subagent.discard',
    '放弃子代理改动',
    '由你审阅后放弃 worktree 子代理尚未合并的改动并清理它的工作树；界面上也可以由用户操作。',
    'external-action',
    'yan subagent discard --id <id>'
  ),
  builtin(
    'subagent.stop',
    '停止子代理',
    '停止一个正在运行的子代理；用 worktree 隔离时改动保留在工作树里，由你审阅后合并或放弃（界面上也可以由用户操作），其他隔离方式直接停止、不额外保留改动。',
    'external-action',
    'yan subagent stop --id <id>'
  ),
  builtin(
    'workflow',
    '工作流编排',
    '把一段 JS 编排脚本交给宿主在后台运行，脚本里的每个 agent() 是一个子代理；成功时通知最终结果，失败时通知错误，主动停止不发完成通知。支持暂停和按记录续跑。写法见 subagent 技能目录里的 workflow.md。',
    'external-action',
    'yan workflow --help'
  ),
  builtin(
    'model.ask',
    '直接调用模型',
    '不派子代理、不带工具，直接调一次模型（翻译或改写一段给全的材料、要第二意见）；批量调用在 yan workflow 脚本里用 model()。',
    'external-action',
    'yan model ask --request-file req.json'
  ),
  builtin(
    'quota.show',
    '查询额度',
    '实时查询已登录账号各额度窗口的已用百分比、重置时间与剩余重置卡（与界面「额度」页同源，只读）。',
    'read',
    'yan quota show [--provider <供应商>]'
  ),
  builtin(
    'timer',
    '计时器',
    '到点自动唤醒本会话接着做：等发布、等额度恢复、过几小时再看一眼时用，不要在终端里 sleep 干等。等待期间不占额度，关掉砚再打开也还在；用户看得到、能取消。会话提供 timer 工具时直接用工具。',
    'write',
    'yan timer set --after 30m --note <到时要做什么>'
  ),
  builtin(
    'browser',
    '内置浏览器自动化',
    '在内置浏览器里导航 / 观察页面 / 点击 / 输入 / 截图等（含标签页、下载及经用户批准后接入本机 Chrome / Edge / Firefox）；\n' +
      '        用 `yan browser --help` 或 `yan browser <动作> --help` 查参数。注意文件与网络边界由宿主执行，不是任意脚本。',
    'external-action',
    'yan browser --help'
  ),
  builtin(
    'terminal',
    '会话终端',
    '查看本会话的终端、在里面运行命令并读取输出、交互输入与按键、开关你自己开的终端（用户在右侧面板实时可见）；写入按 bash 规则在宿主侧审批。用 `yan terminal --help` 查参数。',
    'external-action',
    'yan terminal --help'
  ),
  builtin(
    'phone',
    '操控安卓手机',
    '经 adb 操控用户连着的安卓（Android）手机：读界面元素、截图、按文字或坐标点按、滑动、输入英文、按键、启动应用。用 `yan phone --help` 查参数。',
    'external-action',
    'yan phone --help'
  ),
  builtin(
    'remote.run',
    '批量执行远程命令',
    '用 yan remote run 按别名或 * 通配选择已登记的 SSH 主机或配对电脑。一次审批，支持限并行和先试一台。',
    'external-action',
    'yan remote --help'
  ),
  builtin(
    'remote.ssh',
    '经 SSH 操作另一台电脑',
    '用户在「控制其他电脑」里连上、且对方给这台设备打开了 SSH 的电脑，可以用 `ssh -F <配置> <别名> "<命令>"` 在那台电脑上跑命令（直连和经中继同一个别名；经中继的隧道由砚在后台连着）。用 `yan remote ssh` 列出可用的电脑、别名和配置路径。',
    'external-action',
    'yan remote ssh'
  ),
  builtin(
    'operations.status',
    '操作状态查询',
    '传 --id 查最近 50 次内的操作记录，找不到会报错；不传则列出最近操作（默认 10 条，最多 50 条）。',
    'read',
    'yan operations status [--id <id>] [--limit <n>]'
  ),
  builtin(
    'capabilities',
    '能力目录检索与接入',
    '在可用能力目录里检索（search / discover），为候选生成接入计划（prepare），再按用户批准接入（acquire）。',
    'external-action',
    'yan capabilities search --query-file query.json'
  ),
  builtin(
    'skill',
    '技能读取与保存',
    '读取当前已加载技能的正文（read）；保存为「我的技能」（save）前先展示内容并征得同意，再提交面板批准。',
    'write',
    'yan skill read --id <技能ID>'
  ),
  builtin(
    'mcp',
    'MCP 服务',
    '列出已登记的 MCP 服务、查看某个工具的参数（describe）或调用工具（call）；按用户批准添加、删除、启停 MCP 服务（services / add / remove / enable / disable）。',
    'unknown',
    'yan mcp list'
  ),
  builtin(
    'plugin',
    '砚插件安装',
    '列出、按用户批准安装或卸载砚插件（桌宠、ComfyUI、语音输入、Minecraft 模组开发）。',
    'write',
    'yan plugin list'
  ),
  builtin(
    'package',
    'pi 插件安装',
    '列出、按用户批准安装或卸载 pi 插件（npm 或 git 来源，全局或当前项目）。',
    'write',
    'yan package list'
  ),
  builtin(
    'search',
    '联网搜索与读页',
    '联网搜索（可限定近期 / 站点）、读网页正文、查开发文档库；搜索后端是否可用用 `yan search doctor` 诊断。',
    'external-action',
    'yan search --help'
  ),
  builtin(
    'consent',
    '征求用户同意',
    '查询宿主是否允许使用工具，说明能力、操作、资源与用途。仅 allowed=true 时继续；自动放行不能代替用户明确同意。',
    'external-action',
    'yan consent request --capability <能力> --action <操作>'
  ),
  builtin(
    'session',
    '移动会话、联系其他会话',
    '请用户批准把会话移到另一个文件夹；列出、读取其他会话，或经用户批准给它发消息并自动收到结论。',
    'write',
    'yan session --help'
  ),
  builtin(
    'artifact',
    '附加产物到会话',
    '把项目内的文件作为产物附到会话里，让用户直接看到结果文件。',
    'write',
    'yan artifact attach --path <项目内文件>'
  ),
  builtin(
    'image',
    '生成图片',
    '用设置里配置的图片服务商或本机 SD WebUI 生成图片。',
    'external-action',
    'yan image generate --request-file image.json'
  ),
  builtin(
    'office',
    '读取 Office 与 PDF',
    '读取 .docx / .xlsx / .pptx / .pdf 里的文字内容。',
    'read',
    'yan office read --path <文件>'
  ),
  builtin(
    'file',
    '删除到回收站',
    '删除文件或目录改为移到系统回收站，用户可以从回收站恢复。',
    'write',
    'yan file trash --path <文件或目录>'
  ),
  builtin(
    'question',
    '向用户提问',
    '向用户提一个或几个问题并等回答；会话里有 question 工具时优先用工具，这个命令是兼容入口。',
    'external-action',
    'yan question ask --request-file question.json'
  )
]

export interface CatalogBuildResult {
  capabilities: Capability[]
  skills: SkillRecord[]
  conflicts: string[]
}

export function buildCatalog(
  commands: readonly RawSkillCommand[],
  mcpTools: readonly McpCatalogEntry[] = []
): CatalogBuildResult {
  const skills = skillsFromCommands(commands)
  const merged = [
    ...BUILTIN_CAPABILITIES,
    ...skills.map((record) => record.capability),
    ...mcpTools.map(mcpToolCapability)
  ]
  const { capabilities, conflicts } = dedupeCapabilities(merged)
  return { capabilities, skills, conflicts }
}

export type McpCatalogEntry = {
  serverId: string
  toolName: string
  description?: string
  schemaRevision?: string
  effect?: Capability['effect']
  availability?: Capability['availability']
  owner?: Capability['source']['owner']
  projectScope?: string
}

export function mcpToolCapability(entry: McpCatalogEntry): Capability {
  const described = entry.description?.trim() ?? ''
  const origin = `MCP 服务 ${entry.serverId} 的工具 ${entry.toolName}`
  return {
    id: mcpToolCapabilityId(entry.serverId, entry.toolName),
    kind: 'mcp-tool',
    title: `${entry.serverId} · ${entry.toolName}`,
    description:
      described.length > 0
        ? `${described}（${origin}）`
        : `${origin}（服务未给描述；用 yan mcp describe 看参数）`,
    ...(entry.schemaRevision ? { schemaRevision: entry.schemaRevision } : {}),
    source: {
      owner: entry.owner ?? 'user',
      location: `yan mcp describe --server ${entry.serverId} --tool ${entry.toolName}`
    },
    availability: entry.availability ?? 'ready',
    effect: entry.effect ?? 'unknown',
    ...(entry.projectScope ? { projectScope: entry.projectScope } : {})
  }
}
