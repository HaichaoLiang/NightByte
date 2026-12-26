export function defaultTokenBudget(playerCount = 7) {
  return playerCount >= 8 ? 3_000_000 : 1_000_000
}
