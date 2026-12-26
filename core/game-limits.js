// Shared by the runner and both LLM entry points. Each game has its own stop signal.
const games = new Map()

export function registerLimits(id, control) {
  games.set(id, control)
}

export function releaseLimits(id) {
  games.delete(id)
}

export function limitsFor(id) {
  return games.get(id)
}

export class BudgetExceeded extends Error {
  constructor() {
    super('本局 Token 预算已用完，对局结束。')
  }
}
