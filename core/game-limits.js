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

// Scope provider failures to the recording. A different channel's successful
// response must not mask a broken configuration on this one.
export class ProviderFailure extends Error {
  constructor(provider, model, status) {
    const reason = [400,404,422].includes(status) ? '模型或接口不存在' :
      status === 403 ? '访问被拒绝，请检查密钥和模型权限' :
      status === 401 ? '密钥认证失败' : '未配置密钥'
    super(`渠道 ${provider} 配置错误。出错模型：${model}。 ${reason}${status ? '（HTTP '+status+'）' : ''}，本局已停止。`)
    this.provider = provider
    this.model = model
    this.status = status
  }
}
