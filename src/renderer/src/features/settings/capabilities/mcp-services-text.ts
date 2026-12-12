const ZH = {
  title: 'MCP 服务', global: '全局服务', project: '当前项目',
  globalHint: '所有会话的默认值，项目可单独覆盖。', projectHint: '只影响当前项目。',
  noServices: '还没有服务，添加一个即可使用。',
  add: '添加服务', refresh: '重新读取', details: '详情',
  inherited: '来自全局', projectOnly: '仅当前项目', allSessions: '所有会话', enabled: '已启用', disabled: '已关闭',
  projectOn: '本项目已开启', projectOff: '本项目已关闭', inherit: '恢复全局设置',
  name: '服务名称', command: '启动命令', args: '启动参数（每行一个）', url: '服务地址',
  transport: '连接方式', local: '本地程序', remote: '网络服务', env: '环境变量（可选，明文保存，勿填密钥）',
  save: '保存', cancel: '取消', scope: '使用范围', move: '调整使用范围', moveGlobal: '改为全局服务', moveProject: '改为仅当前项目',
  remove: '删除服务', confirmRemove: '确认删除这个服务？', removeGlobal: '删除全局配置后，新会话将无法使用这个服务。', removeProject: '只删除当前项目的服务配置。',
  confirmMove: '调整服务使用范围？', toGlobal: '其他项目的新会话也将可以使用这个服务。', toProject: '只有当前项目的新会话可以使用这个服务。',
  nextSession: '已保存，新会话生效；也可应用到当前会话。', nextCall: '已保存，后续调用按新设置处理。',
  apply: '应用到当前会话', applied: '已重新加载当前会话的工具，聊天记录保留。',
  configChanged: '配置已变，当前会话需重新加载。', configRead: '当前会话已读取配置，连接未检查。', configUnknown: '已保存，未核对当前会话是否加载。',
  check: '检查连接', checkSession: '检查当前会话', checking: '检查中', checkResult: '当前会话检查结果',
  hostNote: '由砚连接', piNote: '由 pi 连接', source: '配置位置', connection: '连接信息',
  busy: '有任务在运行，结束后再调整。', untrusted: '项目未受信任，项目配置不生效也不能改，可在「权限」里调整。',
  conflict: '有重复的连接配置，请在配置文件里删掉一份。', computer: '电脑操作', openTools: '前往本机工具',
  failed: '操作失败，请重试。', envInvalid: '环境变量需要填写 JSON 字符串键值对象。', scopeLabel: '管理范围'
}
type Labels = typeof ZH
const EN: Labels = {
  title: 'MCP services', global: 'Global services', project: 'Current project',
  globalHint: 'Defaults for all sessions; projects can override.', projectHint: 'Affects only this project.',
  noServices: 'No services yet. Add one to get started.',
  add: 'Add service', refresh: 'Refresh', details: 'Details',
  inherited: 'From global', projectOnly: 'This project only', allSessions: 'All sessions', enabled: 'Enabled', disabled: 'Disabled',
  projectOn: 'Enabled for this project', projectOff: 'Disabled for this project', inherit: 'Restore global default',
  name: 'Service name', command: 'Command', args: 'Arguments (one per line)', url: 'Service URL',
  transport: 'Connection', local: 'Local program', remote: 'Network service', env: 'Environment (optional, plain text, no secrets)',
  save: 'Save', cancel: 'Cancel', scope: 'Available in', move: 'Change scope', moveGlobal: 'Make global', moveProject: 'Use only in this project',
  remove: 'Remove service', confirmRemove: 'Remove this service?', removeGlobal: 'New sessions will no longer have this global service.', removeProject: 'Remove only this project’s service configuration.',
  confirmMove: 'Change service scope?', toGlobal: 'New sessions in other projects will also have this service.', toProject: 'Only new sessions in this project will have this service.',
  nextSession: 'Saved for new sessions. You can also apply it to this session.', nextCall: 'Saved. Subsequent calls use the updated settings.',
  apply: 'Apply to this conversation', applied: 'Reloaded this session’s tools. Chat history is kept.',
  configChanged: 'Config changed. Reload this session to use it.', configRead: 'This session read the config. Connections not checked.', configUnknown: 'Saved. Not yet confirmed in this session.',
  check: 'Check connection', checkSession: 'Check this session', checking: 'Checking', checkResult: 'Current session status',
  hostNote: 'Connected by Inkstone', piNote: 'Connected by pi', source: 'Configuration file', connection: 'Connection details',
  busy: 'A task is running. Adjust after it finishes.', untrusted: 'Project not trusted: its config is inactive and read-only. Change this in Permissions.',
  conflict: 'Duplicate connection config. Remove one from its file.', computer: 'Computer use', openTools: 'Open local tools',
  failed: 'Operation failed. Please retry.', envInvalid: 'Enter environment variables as a JSON object with string values.', scopeLabel: 'Scope'
}
export const mcpServicesText = (lang: string): Labels => lang === 'en-US' ? EN : ZH
