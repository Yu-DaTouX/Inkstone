// 审批卡边缘颜色：按守卫给出的理由估计「批错了」的代价。只影响颜色，不改变要不要审批、能不能批准。
export type ApprovalRisk = 'low' | 'medium' | 'high' | 'critical'

interface RiskInput {
  kind: string
  tool?: string
  reasons?: readonly string[]
  danger?: string
}

// 找不回来、波及整台机器或账号的操作
const CRITICAL = [
  '删除关键位置',
  '切换目录后清空当前目录',
  '格式化或',
  '递归删除大范围目录',
  '递归删除的目标来自管道输入',
  '无法排除删除关键位置',
  '递归修改根目录的权限或属主',
  '修改项目之外的系统或凭证文件',
  '读取砚保存的账号与 Key',
  '删除数据库或数据表'
]

// 会丢数据或对外生效、但范围有限的操作
const HIGH = [
  'Git 强制推送',
  'git reset --hard',
  'git clean',
  '还原整个工作区',
  '删除 Git stash',
  '递归删除项目之外的目录',
  '以管理员身份删除文件',
  '把网络内容直接交给 shell',
  '发布 npm 包',
  '关机或重启',
  '删除注册表项',
  '写入开机、登录或定时自动运行的位置',
  '修改 pi 或砚的配置、凭据或扩展',
  '从命令行安装技能',
  '砚无法检查',
  '砚无法判断',
  '难以撤销'
]

function matches(reasons: readonly string[], list: readonly string[]): boolean {
  return reasons.some((reason) => list.some((key) => reason.includes(key)))
}

export function approvalRisk(request: RiskInput): ApprovalRisk {
  // 子 Agent、SSH 远端的理由带前缀，照样按关键词认
  const reasons = request.reasons ?? []
  if (matches(reasons, CRITICAL)) return 'critical'
  if (request.kind === 'delete' || matches(reasons, HIGH)) return 'high'
  if (request.kind === 'danger' || request.kind === 'outside' || request.kind === 'move' || request.kind === 'message' || request.danger) return 'medium'
  if (request.kind === 'permission' && (request.tool === 'bash' || request.tool === 'powershell')) return 'medium'
  return 'low'
}
