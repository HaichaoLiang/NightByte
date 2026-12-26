import { randomUUID } from 'node:crypto'
import { defaultHistoryRounds } from './budget.js'
import { lineup } from './roles.js'

export const isWolf = role => role === 'werewolf' || role === 'wolf_king'
export const side = role => isWolf(role) ? 'werewolf' : 'villager'
export const getAlive = game => game.players.filter(p => p.alive)
export const getAliveIndices = game => game.players.flatMap((p,i) => p.alive ? [i] : [])
export const getAliveByParty = (game, party) => getAlive(game).filter(p => p.party === party)
export const getWolves = game => getAliveByParty(game, 'werewolf')

export function validateOptions(options) {
  const { playerCount, variant = 'standard', playerModels, witchSelf = 'first', intervalMs = 0 } = options
  const roster = lineup(playerCount, variant)
  if (!['first','never'].includes(witchSelf)) throw new Error('请选择女巫自救规则')
  if (!Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 60000) throw new Error('请求间隔须在 0–60 秒之间')
  if (options.tokenBudget !== undefined && (!Number.isSafeInteger(options.tokenBudget) || options.tokenBudget < 1)) throw new Error('Token 预算须为正整数')
  if (options.historyRounds !== undefined && (!Number.isInteger(options.historyRounds) || options.historyRounds < 1 || options.historyRounds > 15)) throw new Error('保留历史轮次须在 1–15 之间')
  if (options.electMayor != null && typeof options.electMayor !== 'boolean') throw new Error('警长设置无效')
  if (options.names != null && (!Array.isArray(options.names) || options.names.length < playerCount ||
    options.names.slice(0,playerCount).some(n => typeof n !== 'string' || !n.trim()) ||
    new Set(options.names.slice(0,playerCount)).size !== playerCount)) throw new Error('玩家名称必须齐全且不重复')
  if (playerModels !== undefined && (!Array.isArray(playerModels) || playerModels.length !== roster.length ||
      Array.from(playerModels).some(m => typeof m !== 'string' || !m.trim()))) throw new Error('请为每位玩家选择模型')
  return roster
}

export function createGame(names, options = {}) {
  const count = names.length
  const cards = validateOptions({ ...options, names, playerCount: count })
  const model = options.model || 'claude-sonnet-4-6'
  const draw = [...cards]
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i+1))
    ;[draw[i],draw[j]] = [draw[j],draw[i]]
  }
  const players = names.map((name,index) => {
    const role = draw[index]
    const party = side(role)
    return {
      name, index, role, party, alive: true,
      model: options.playerModels?.[index] || model,
      inbox: [], seen: 0
    }
  })
  return {
    id: randomUUID(), createdAt: new Date().toISOString(), players, model: players[0].model,
    phase:'night', round:1, log:[], history:[], mayor:null, lastDeath:null,
    electMayor: options.electMayor ?? count >= 8,
    witchSelf: options.witchSelf || 'first', guardLast:null,
    antidote:true, poison:true, pending:[], enableThoughts:!!options.enableThoughts,
    intervalMs:options.intervalMs || 0, variant:options.variant || 'standard',
    historyRounds:options.historyRounds ?? defaultHistoryRounds,
    winner:null, winReason:null
  }
}

export function checkWin(game) {
  if (game.winner) return true
  const alive = getAlive(game)
  if (!alive.some(p => isWolf(p.role))) {
    game.winner = 'villager'
    game.winReason = 'wolves_eliminated'
  } else if (!alive.some(p => p.role === 'villager')) {
    game.winner = 'werewolf'
    game.winReason = 'civilians_eliminated'
  } else if (!alive.some(p => !isWolf(p.role) && p.role !== 'villager')) {
    game.winner = 'werewolf'
    game.winReason = 'gods_eliminated'
  } else return false
  game.phase = 'done'
  return true
}

// Night choices are committed here. Their consequences stay hidden during the first election.
export function resolveNight(game, { guard = null, target = null, save = false, poison = null }) {
  const alive = i => Number.isInteger(i) && game.players[i]?.alive
  const actor = role => getAlive(game).find(p => p.role === role)
  if (guard !== null && (!actor('guard') || !alive(guard) || guard === game.guardLast)) throw new Error('守卫目标无效')
  if (target !== null && !alive(target)) throw new Error('狼刀目标无效')
  if (save && (!game.antidote || !actor('witch') || target === null || poison !== null ||
    (actor('witch').index === target && (game.witchSelf === 'never' || game.round !== 1)))) throw new Error('本夜不能使用解药')
  if (poison !== null && (!actor('witch') || !game.poison || !alive(poison) || actor('witch').index === poison)) throw new Error('本夜不能使用毒药')
  game.guardLast = guard
  if (save) game.antidote = false
  if (poison !== null) game.poison = false
  const deaths = []
  if (target !== null && (target === guard) === save) deaths.push({ index: target, cause: 'wolf' })
  if (poison !== null) {
    if (deaths[0]?.index === poison) deaths[0].cause = 'poison'
    else deaths.push({ index:poison, cause:'poison' })
  }
  return deaths
}

export function order(game, start, direction = 1) {
  const n = game.players.length
  return Array.from({length:n}, (_,i) => (start + direction * i + n) % n).filter(i => game.players[i].alive)
}

export function leaders(votes, mayor = null) {
  const counts = new Map()
  for (const { voter, target } of votes) {
    if (target == null) continue
    counts.set(target, (counts.get(target) || 0) + (voter === mayor ? 1.5 : 1))
  }
  const high = Math.max(0,...counts.values())
  return { votes:high, tied:[...counts.keys()].filter(i => counts.get(i) === high) }
}
