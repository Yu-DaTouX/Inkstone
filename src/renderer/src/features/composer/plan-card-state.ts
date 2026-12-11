export function planCardVisible(hasTodos: boolean, latestRound: number | null, userMessages: number): boolean {
  return hasTodos && (latestRound === null || userMessages <= latestRound)
}
