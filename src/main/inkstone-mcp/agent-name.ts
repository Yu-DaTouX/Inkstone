// 发到砚里的消息标明来自哪个 Agent。MCP 客户端只报软件名，按用户熟悉的叫法对应；名字是对方自报的，只用来显示。

import { agentLabel } from '../../shared/session-message'

const KNOWN: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bclaude\b/, 'Claude'],
  [/\b(?:codex|openai|chatgpt|gpt)\b/, 'ChatGPT'],
  [/\bmuse\b/, 'Muse'],
  [/\bgemini\b/, 'Gemini'],
  [/\bcursor\b/, 'Cursor']
]

function known(name: string): string | undefined {
  const words = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ')
  return KNOWN.find(([pattern]) => pattern.test(words))?.[1]
}

/** 配对时起的名字优先；没起名就看客户端怎么介绍自己 */
export function agentNameOf(given: string | undefined, client: { name?: string; title?: string } | undefined): string {
  if (given) return KNOWN.find(([pattern]) => new RegExp(`^${pattern.source}$`).test(given.toLowerCase()))?.[1] ?? agentLabel(given)
  const said = [client?.name, client?.title].filter((item): item is string => !!item?.trim())
  return said.map(known).find(Boolean) ?? agentLabel(client?.title?.trim() || client?.name || 'MCP')
}
