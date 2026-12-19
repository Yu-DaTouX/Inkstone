import { useI18n } from '../../../i18n'
import { defineLabels } from '../../../i18n/define-labels'

type CapsTextKey = keyof typeof EN

const [ZH, EN] = defineLabels({
  extensions: ['已装插件', 'Installed plugins'],
  instructions: ['全局指令', 'Global instructions'],
  instructionsHint: ['适用于所有项目，新会话生效。也可以在会话中请 Agent 修改全局指令。', 'Applies to new sessions in all projects. You can also ask Agent to edit global instructions in chat.'],
  instructionsEdit: ['编辑', 'Edit'],
  instructionsContent: ['指令内容', 'Instructions'],
  instructionsExample: ['例如：用中文回复，保留代码中的英文标识符。', 'For example: Keep replies concise and include test results.'],
  instructionsSaved: ['已保存全局指令，新会话生效。', 'Global instructions saved for new sessions.'],
  prompts: ['提示词模板', 'Prompt templates'],
  sectionReload: ['重新读取', 'Reload'],
  tabSkills: ['技能与插件', 'Skills & plugins'],
  tabMcp: ['连接（MCP）', 'Connections (MCP)'],
  tabTools: ['本机工具', 'Local tools'],
  skillsLoadedNote: ['停用、启用和新装的技能对新会话生效；内置技能不列出。', 'Changes apply to new sessions; bundled skills are not listed.'],
  skillDisabled: ['已停用', 'Disabled'],
  skillReveal: ['打开文件夹', 'Open folder'],
  skillTrash: ['删除', 'Delete'],
  skillTrashConfirm: ['技能文件夹会移到回收站，可找回。', 'The skill folder moves to the Recycle Bin.'],
  skillToggleLabel: ['启用技能 {name}', 'Enable skill {name}'],
  extensionsPackagesNote: ['插件以你的身份运行代码，无沙箱。', 'Plugins run code as you, with no sandbox.'],
  marketNoAutoNote: ['插件目录可能联网更新。', 'The plugin catalog may refresh over the network.'],
  promptsHiddenHint: ['用 /名称 调用；也可直接改目录里的 .md 文件。', 'Run with /name, or edit the .md files directly.'],
  promptsNoSession: ['打开会话后显示提示词。', 'Open a session to view prompts.'],
  promptsLoaded: ['本次会话已加载', 'Loaded in this session'],
  promptHiddenTag: ['隐藏于菜单', 'Hidden from menu'],
  promptsEmpty: ['当前会话还没有提示词模板。', 'No prompt templates in this session.'],
  promptsRefresh: ['刷新列表', 'Refresh list'],
  promptUserDirectory: ['用户模板（所有项目）', 'User templates (all projects)'],
  promptProjectDirectory: ['项目模板（当前会话）', 'Project templates (current session)'],
  promptOpenDirectory: ['打开模板目录', 'Open template folder'],
  promptOpenFailed: ['无法打开模板目录', 'Could not open the template folder'],
  promptCreate: ['新建模板', 'New template'],
  promptName: ['命令名称', 'Command name'],
  promptNameHint: ['英文或数字开头，可含 - 和 _', 'Starts with a letter or digit; - and _ allowed'],
  promptContent: ['提示词正文', 'Instructions'],
  promptContentPlaceholder: ['如：把后面的内容译成英文，只输出译文', 'e.g. Translate the text below into English, output only the translation'],
  promptCreateHint: ['保存为用户模板，用 /命令名 调用。', 'Saved as a user template; run it with /name.'],
  promptSave: ['保存', 'Save'],
  promptSaveFailed: ['无法创建模板', 'Could not create the template'],
  promptRetryReload: ['重试加载', 'Retry loading'],
  promptSavedReloadFailed: ['文件已保存，但未加载：{error}。可稍后重试。', 'Saved, but not loaded: {error}. Retry later.'],
  promptSavedNoSession: ['模板已保存，打开新会话后即可使用。', 'Template saved. It will be available when you open a new session.'],
  promptSavedLocation: ['已保存至：{path}', 'Saved to: {path}'],
  promptCreated: ['模板 /{name} 已创建并加载。', 'Template /{name} was created and loaded.'],
  promptNotLoaded: ['重载后未找到模板 /{name}，请检查同名命令或模板加载设置', 'Template /{name} was not found after reloading. Check for command conflicts or template loading settings'],
  skillRemoveConfirm: ['将删除该技能文件，不能撤销。', 'Deletes the skill files; cannot be undone.'],
  skillRemoveScopeChanged: ['会话已变化，未执行移除，请重新确认。', 'Session changed; nothing removed. Confirm again.'],
  pkgStaleResult: ['项目已切换，结果未应用，请核对新项目。', 'Project changed; result not applied. Check the new project.'],
  installSource: ['来源', 'Source'],
  installedNotLoaded: ['已安装，尚未加载', 'Installed, not loaded'],
  loadFailed: ['读取失败', 'Load failed'],
  reloaded: ['已重新读取', 'Reloaded'],
  mcpToggleLabel: ['启用 {name}', 'Enable {name}'],
  mcpRemove: ['删除', 'Delete'],
  mcpRemoveTitle: ['删除 MCP 服务「{name}」', 'Delete MCP server “{name}”'],
  mcpRemoveBody: ['从 {path} 移除，不能撤销；新会话生效。', 'Removed from {path}; cannot be undone.'],
  mcpSaved: ['已写入 {path}，新会话生效。', 'Written to {path}; applies to new sessions.'],
  codegraphTitle: ['CodeGraph', 'CodeGraph'],
  codegraphGuide: ['尚未加入 pi MCP；加入后可为项目建代码索引。', 'Not in pi MCP yet; add it to index projects.'],
  voiceSetupTitle: ['转写程序与模型', 'Program & models'],
  voiceSetupHint: ['下载见下方「转写程序与模型」。', 'Download below under Program & models.']
})

export function capsText(lang: string, key: CapsTextKey): string {
  return (lang === 'en-US' ? EN : ZH)[key]
}

export function fillCapsText(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match)
}

export function useCapsText(): (key: CapsTextKey, values?: Record<string, string>) => string {
  const { lang } = useI18n()
  return (key, values) => values ? fillCapsText(capsText(lang, key), values) : capsText(lang, key)
}
