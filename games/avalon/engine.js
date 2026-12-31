import { randomInt, randomUUID } from 'node:crypto'
import { lineup, party, questSizes, failsRequired } from './roles.js'
import { defaultHistoryRounds } from './budget.js'
export { failsRequired }
export const questSize = (count,index) => questSizes(count)[index]

export function validateOptions(options) {
  const {playerCount:n,playerModels,names,intervalMs=0,discussionRounds=1,historyRounds=5,tokenBudget=1} = options
  if (options.includeLady!==undefined && typeof options.includeLady!=='boolean') throw new Error('湖中仙女开关必须是布尔值')
  const roles=lineup(n,options)
  const validList = list => Array.isArray(list) && list.length===n &&
    Array.from(list).every(v=>typeof v==='string' && v.trim())
  if (playerModels!==undefined && !validList(playerModels)) throw new Error('请为每个座位选择模型，数量须与人数一致')
  if (names!==undefined && (!validList(names) || new Set(names.map(x=>x.trim())).size!==n)) throw new Error('玩家名称必须齐全且不重复')
  if (options.model!==undefined && (typeof options.model!=='string' || !options.model.trim())) throw new Error('模型名不能为空')
  if (!Number.isSafeInteger(tokenBudget) || tokenBudget<1) throw new Error('Token 预算须为正整数')
  if (!Number.isInteger(historyRounds) || historyRounds<1 || historyRounds>15) throw new Error('保留历史轮次须在 1–15 之间')
  if (!Number.isInteger(intervalMs) || intervalMs<0 || intervalMs>60000) throw new Error('请求间隔须在 0–60 秒之间')
  if (![0,1].includes(discussionRounds)) throw new Error('讨论轮数只能是 0 或 1')
  if (options.enableThoughts!==undefined && typeof options.enableThoughts!=='boolean') throw new Error('角色独白设置无效')
  return roles
}

export function createGame(names, options={}) {
  const n=names.length
  const deck=validateOptions({playerCount:n,...options,names})
  for (let i=n-1;i>0;i--) {
    const j=randomInt(i+1)
    ;[deck[i],deck[j]]=[deck[j],deck[i]]
  }
  const players=names.map((name,index)=>({
    name:name.trim(), index, role:deck[index], party:party(deck[index]), alive:true,
    model:options.playerModels?.[index] || options.model || 'claude-sonnet-4-6', inbox:[], seen:0,
  }))
  const leader=randomInt(n)
  const ladyHolder=(leader+1)%n+1
  return {
    includeLady:!!options.includeLady, ladyHolder:options.includeLady ? ladyHolder : null, ladyInspected:new Set(),
    ...(options.includeLady ? {publicStart:{ladyHolder}} : {}),
    id:randomUUID(),createdAt:new Date().toISOString(),players,model:players[0].model,
    phase:'propose',round:1,leader,rejections:0,team:[],questResults:[],
    history:[],log:[],enableThoughts:!!options.enableThoughts,discussionRounds:options.discussionRounds ?? 1,
    historyRounds:options.historyRounds ?? defaultHistoryRounds,intervalMs:options.intervalMs ?? 0,
    winner:null,winReason:null,
  }
}

export function checkWin(g) {
  if (g.phase==='done') return true
  const successes=g.questResults.filter(q=>q.success).length
  if (g.rejections>=5) g.winReason='five_rejections'
  else if (g.questResults.length-successes>=3) g.winReason='three_failed_quests'
  else if (g.assassination!=null) {
    g.winReason=g.players[g.assassination].role==='merlin'?'assassination_hit':'assassination_miss'
  } else {
    if (successes>=3) g.phase='assassinate'
    return false
  }
  g.winner=g.winReason==='assassination_miss'?'good':'evil'
  g.phase='done'
  return true
}

export function applyTeamVote(g,votes) {
  const size=g.players.length
  if (votes.length!==size || new Set(votes.map(v=>v.voter)).size!==size ||
      votes.some(v=>!Number.isInteger(v.voter)||!g.players[v.voter]||typeof v.approve!=='boolean')) throw new Error('队伍投票须每人一票')
  const approved=votes.filter(v=>v.approve).length>size/2
  if (approved) g.phase='quest'
  else {
    g.rejections++
    g.leader=(g.leader+1)%size
    g.phase='propose'
    checkWin(g)
  }
  return approved
}

// Ballots are local to this call and follow team order. Only the aggregate escapes.
export function resolveQuest(g,ballots) {
  const n=g.players.length
  if (g.team.length!==questSize(n,g.round-1) || new Set(g.team).size!==g.team.length ||
      g.team.some(i=>!Number.isInteger(i)||!g.players[i]) || ballots.length!==g.team.length ||
      Array.from(ballots).some(b=>typeof b!=='boolean')) throw new Error('任务队伍或票数异常')
  const failCount=ballots.filter((success,j)=>!success && g.players[g.team[j]].party==='evil').length
  const result={round:g.round,team:g.team.map(i=>g.players[i].name),leader:g.players[g.leader].name,
    failCount,success:failCount<failsRequired(n,g.round-1)}
  g.questResults.push(result)
  g.leader=(g.leader+1)%n
  g.rejections=0
  g.phase='propose'
  if (!checkWin(g) && ladyAvailable(g)) g.phase='lady'
  return result
}

// Unlike internal team indices, the card and its public transfers use 1-based seats.
export function ladyAvailable(g) {
  return g.includeLady && ['propose','lady'].includes(g.phase) && [2,3,4].includes(g.round) &&
    g.questResults.at(-1)?.round===g.round && g.ladyInspected.size===g.round-2
}

export function ladyTargets(g) {
  return g.players.map(p=>p.index+1).filter(n=>n!==g.ladyHolder && !g.ladyInspected.has(n))
}

export function applyLady(g, holder, target) {
  if (!ladyAvailable(g) || holder!==g.ladyHolder || !ladyTargets(g).includes(target)) {
    throw new Error('湖中仙女只能由当前持有者查验其他未被查验过的玩家')
  }
  const side=g.players[target-1].party==='good'?'善良':'邪恶'
  g.players[holder-1].inbox.push('你用湖中仙女查验了'+target+'号，其阵营为'+side+'。')
  // A gateway can echo a private prompt in a later error response.
  g.hideProviderMessages=true
  g.ladyInspected.add(target)
  g.ladyHolder=target
  g.phase='propose'
  g.round++
}

export function resolveAssassination(g,target) {
  if (g.phase!=='assassinate' || !Number.isInteger(target) || !g.players[target] || g.players[target].role==='assassin') throw new Error('刺杀目标无效')
  g.assassination=target
  return checkWin(g)
}
