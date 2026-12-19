import { agentOwnedPiArgs } from './agent-context'

export const READ_ONLY_TOOLS = ['read', 'grep', 'find', 'ls']
export const READ_ONLY_EXTENSION_TOOLS = ['git_inspect', 'web_search', 'web_fetch', 'web_docs']
// 和 pi 的默认内置工具一致（新派的可写子代理就是这一组）
export const WRITABLE_TOOLS = ['read', 'bash', 'edit', 'write']

export function defaultSubagentThinking(model: string | undefined): string | undefined {
  return model && /deepseek-v4\.1-flash/i.test(model) ? 'high' : undefined
}

export function subagentPiArgs(options: { sessionDir: string; sessionFile?: string; relocateSession?: boolean; native: boolean; readOnly: boolean; model?: string; systemPrompt?: string; extensions?: string[]; readOnlyExtension?: string; thinkingLevel?: string; mcp?: boolean; grantWriteTools?: boolean }): string[] {
  const thinking = options.thinkingLevel ?? defaultSubagentThinking(options.model)
  const base = ['--session-dir', options.sessionDir, ...(options.sessionFile ? [options.relocateSession ? '--fork' : '--session', options.sessionFile] : []), '--no-extensions', ...(options.extensions?.flatMap(path => ['--extension', path]) ?? []), ...(options.systemPrompt ? ['--append-system-prompt', options.systemPrompt] : []), ...(options.model ? ['--model', options.model] : []), ...(thinking ? ['--thinking', thinking] : []), ...(options.mcp ? [] : ['--no-mcp'])]
  if (!options.readOnly) {
    const args = agentOwnedPiArgs(base, options.native)
    // pi 续接会话时按记录里的工具集恢复，内置工具不会自动补回；只读切可写后要用 +name 把写工具加回去
    return options.grantWriteTools ? [...args, '--tools', WRITABLE_TOOLS.map(name => `+${name}`).join(',')] : args
  }
  const tools = options.readOnlyExtension ? [...READ_ONLY_TOOLS, ...READ_ONLY_EXTENSION_TOOLS] : READ_ONLY_TOOLS
  return [...base, ...(options.readOnlyExtension ? ['--extension', options.readOnlyExtension] : []), '--no-skills', '--no-context-files', '--tools', tools.join(',')]
}
