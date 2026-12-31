export const COMPUTER_MENTION = '电脑'

// The '@' must not follow a word character, otherwise "a@computer.com" would count as a request.
export function mentionsComputerUse(text: string): boolean {
  return /(?:^|[^\w@\\/.])@(?:电脑|computer(?![\w.-]))/i.test(text)
}

/** @ 后面已经写完一台远程主机，接着写的是远端目录或正文，不是本机路径。配对电脑名后面跟斜杠可能是同名的本机文件夹，不算 */
export function leadsWithRemoteHost(query: string): boolean {
  return /^(?:inkstone-[a-z0-9-]{1,40}[\s，。；：:]|ssh:[a-z0-9][a-z0-9._-]{0,127}[\s，。；：:/])/i.test(query)
}

/** 正文刚写完 Linux 主机，光标处接着写的 /srv 是远端目录，不是斜杠命令 */
export function endsWithLinuxHost(text: string): boolean {
  return /(?:^|[^\w@\\/.])@ssh:[a-z0-9][a-z0-9._-]{0,127}[ \t]+$/i.test(text)
}

/** 消息里 @ 到的 SSH 主机：配对电脑的 inkstone-<名字>，或 Linux 主机的 @ssh:<别名>（返回时不带 ssh:） */
export function mentionedSshAliases(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/(?:^|[^\w@\\/.])@(?:(inkstone-[a-z0-9-]{1,40})|ssh:([a-z0-9][a-z0-9._-]{0,127}))(?![\w.-])/gi)) found.add((match[1] ?? match[2]).toLowerCase())
  return [...found]
}
