export const COMPUTER_MENTION = '电脑'

// The '@' must not follow a word character, otherwise "a@computer.com" would count as a request.
export function mentionsComputerUse(text: string): boolean {
  return /(?:^|[^\w@\\/.])@(?:电脑|computer(?![\w.-]))/i.test(text)
}

/** 消息里 @ 到的砚 SSH 别名（远程控制给每台电脑登记的 inkstone-<名字>） */
export function mentionedSshAliases(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/(?:^|[^\w@\\/.])@(inkstone-[a-z0-9-]{1,40})(?![\w.-])/gi)) found.add(match[1].toLowerCase())
  return [...found]
}
