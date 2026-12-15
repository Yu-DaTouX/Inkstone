export const COMPUTER_MENTION = '电脑'

// The '@' must not follow a word character, otherwise "a@computer.com" would count as a request.
export function mentionsComputerUse(text: string): boolean {
  return /(?:^|[^\w@\\/.])@(?:电脑|computer(?![\w.-]))/i.test(text)
}
