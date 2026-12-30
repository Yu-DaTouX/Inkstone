export const COMPUTER_MENTION = '电脑'

// The '@' must not follow a word character, otherwise "a@computer.com" would count as a request.
export function mentionsComputerUse(text: string): boolean {
  return /(?:^|[^\w@\\/.])@(?:电脑|computer(?![\w.-]))/i.test(text)
}

/** 消息里 @ 到的 SSH 主机：配对电脑的 inkstone-<名字>，或 Linux 主机的 @ssh:<别名>（返回时不带 ssh:） */
export function mentionedSshAliases(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/(?:^|[^\w@\\/.])@(?:(inkstone-[a-z0-9-]{1,40})|ssh:([a-z0-9][a-z0-9._-]{0,127}))(?![\w.-])/gi)) found.add((match[1] ?? match[2]).toLowerCase())
  return [...found]
}
