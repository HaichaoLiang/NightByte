export const defaultHistoryRounds = 5

export function defaultTokenBudget(playerCount = 7) {
  return Math.min(4, Math.max(1, playerCount - 5)) * 1_000_000
}
