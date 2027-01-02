import { ProviderFailure, BudgetExceeded } from '../../core/game-limits.js'
import { setTimeout as wait } from 'node:timers/promises'
import * as engine from './engine.js'
import { monologue, neutralNote } from './monologue.js'
import { normalizeAnalysis, decide, speechLimits, thoughtLimit, reasonLimit } from './prompts.js'
import { roleNames } from './roles.js'
export { defaultTokenBudget, defaultHistoryRounds } from './budget.js'
export { validateOptions } from './engine.js'

export const id = 'werewolf'
export const name = '狼人杀'
export const description = '5–12 人随机抽牌，首夜后竞选警长，狼人屠边，好人清狼。'
export const defaultConfig = {
  playerCount: 7,
  model: 'claude-sonnet-4-6',
  enableThoughts: true,
  enableDigest: true,
  enableFactCheck: true,
  discussionRounds: 1,
  winCondition: 'edge',
}

const brands = [
  [/^(?:chat[ -]?gpt|gpt|o[134])(?=[\d. _-]|$)/i, 'Chat GPT'],
  [/^grok/i, 'Grok'],
  [/^deepseek/i, 'DeepSeek'],
  [/^claude/i, 'Claude'],
  [/^gemini/i, 'Gemini'],
  [/^kimi/i, 'Kimi'],
  [/^glm/i, 'GLM'],
  [/^(?:doubao|豆包)/i, '豆包'],
  [/^(?:qwen|通义千问)/i, 'Qwen'],
]

function seatNames(options, count) {
  const labels = Array.from({ length: count }, (_, i) => {
    const model = options.playerModels?.[i] || options.model || defaultConfig.model
    const label = options.modelLabels?.[i]?.trim() || model
    const id = model.split('/').pop()
    return brands.find(([pattern]) => pattern.test(id) || pattern.test(label))?.[1] || label
  })
  const used = new Set()
  return labels.map((label, i) => {
    let name = label
    if (labels.indexOf(label) !== labels.lastIndexOf(label) || label === '弃票') {
      name = label + ' · ' + (i+1) + '号'
    }
    while (used.has(name)) name += ' · ' + (i+1) + '号'
    used.add(name)
    return name
  })
}

export function setup(options = {}) {
  const count = options.playerCount ?? defaultConfig.playerCount
  engine.validateOptions({ ...options, playerCount:count })
  const names = options.names?.slice(0,count) ?? seatNames(options,count)
  const game = engine.createGame(names, { enableThoughts:defaultConfig.enableThoughts, ...options, playerCount: count })
  game.enableDigest = options.enableDigest ?? defaultConfig.enableDigest
  game.enableFactCheck = options.enableFactCheck ?? defaultConfig.enableFactCheck
  game.decide = options.decide || decide
  return game
}

export const isOver = game => game.phase === 'done'

export function forceEnd(game, reason) {
  game.winner = 'draw'
  game.winReason = reason
  game.phase = 'done'
}

export function getDisplayState(game) {
  const aliveWolves = engine.getWolves(game).length
  const aliveTotal = engine.getAlive(game).length
  const totalWolves = game.players.filter(p => engine.isWolf(p.role)).length
  return {
    aliveWolves, aliveVillagers:aliveTotal-aliveWolves, aliveTotal,
    totalWolves, totalVillagers:game.players.length-totalWolves, round:game.round,
    mayor:game.players[game.mayor]?.name || null,
  }
}

export function getCurrentPhase(game) {
  const phases = { night: 'night', day: 'day' }
  const name = phases[game.phase]
  if (!name) return null
  return { name, execute: (g, context) => new Referee(g, context)[name]() }
}

const isBallot = kind => kind === 'vote' || kind === 'mayor_vote'
const textOf = value => typeof value === 'string' ? value.trim() : ''
const everyone = g => engine.getAliveIndices(g)
const wolves = g => everyone(g).filter(i => engine.isWolf(g.players[i].role))

// Use Unicode code points so a cut cannot leave half of a surrogate pair.
function clip(text, limit) {
  return Array.from(text).slice(0,limit).join('')
}

function inGame(text) {
  return !/贴脸|我发誓|拿.*发誓|我是(?:一个)?(?:AI|语言模型)|系统提示词|API[_ ]?KEY|场外信息/i.test(text)
}

function voteMessage(target, message) {
  if (target === null) return '弃票'
  const reason = message.replace(/^我?投(?:给)?\s*\d+\s*号[，,。：:、\s-]*/u, '').trim()
  const prefix = '投' + (target + 1) + '号'
  return reason && inGame(reason) ? prefix + '，' + clip(reason,reasonLimit) : prefix
}

class Referee {
  constructor(game, { onEvent, checkPause = async () => {} }) {
    this.g = game
    this.onEvent = onEvent || (() => {})
    this.checkPause = checkPause
    this.electing = false
    this.interrupts = game.interrupts ??= new Map()
  }

  name(i) { return this.g.players[i]?.name }
  find(role) { return this.g.players.findIndex(p => p.alive && p.role === role) }
  emit(type, data = {}, publicText = '') {
    const event = { type, round:this.g.round, ...data }
    this.g.log.push(event)
    this.onEvent(event)
    if (publicText) this.publish(publicText)
  }
  publish(text) {
    this.g.history.push('第' + this.g.round + '轮：' + text)
  }
  announce(message) { this.emit('narrator', {message}, message) }

  async ask(i, kind, prompt, actions, targets = [], interrupt = false) {
    const g = this.g
    await this.checkPause()
    // Keep pause and stop responsive even with long provider intervals.
    while (g.nextRequest > Date.now()) {
      await wait(Math.min(100, g.nextRequest - Date.now()))
      await this.checkPause()
    }
    g.nextRequest = Date.now() + g.intervalMs
    const actor = g.players[i]
    const canExplode = interrupt && actor.alive && engine.isWolf(actor.role)
    const canPlan = kind === 'wolf' || (canExplode && (['pk','pk_plan'].includes(kind) ||
      (!g.speechesFinished && !['vote','mayor_vote'].includes(kind))))
    let reply
    try {
      reply = await g.decide(g, i, {kind, prompt, actions, targets, interrupt:canExplode, canPlan}) || {}
    } catch (err) {
      g.signal?.throwIfAborted()
      if (err instanceof BudgetExceeded || err instanceof ProviderFailure) throw err
      const timeout = err.name === 'TimeoutError' || /timeout|timed out/i.test(err.message)
      const reason = timeout ? '请求超时' : err.correction || (err.status ? '服务商错误 '+err.status : '模型调用失败')
      const message = actor.name+' '+reason+'，本次跳过。'
      this.emit('model_pass', {...err.providerDetail, player:actor.name, model:actor.model, kind, reason, message})
      reply = {action:'pass', modelFailed:true, muted:timeout && speechLimits.has(kind)}
    }
    await this.checkPause()
    if (g.enableFactCheck && reply.factCheckFailed) {
      this.emit('fact_check',{player:actor.name,kind,detail:reply.factDetail})
    }
    const action = textOf(reply.action).toLowerCase()
    const thought = g.enableThoughts && !reply.modelFailed ? clip(monologue(reply.thought),thoughtLimit) : ''
    // A missing note must not reveal the decision before its public event.
    // Ballot notes are held privately until every target has been revealed.
    const dramatic = action === 'explode' || action === 'shoot'
    if (g.enableThoughts && !reply.modelFailed && (dramatic || (thought && !isBallot(kind)))) {
      this.emit('thought', {
        player:actor.name, kind, thought:thought || neutralNote, source:thought ? 'thought' : 'neutral',
      })
    }
    if (g.enableThoughts && !reply.modelFailed && reply.analysis) {
      const data = normalizeAnalysis(reply.analysis,g.players.length)
      if (data.suspect || data.trust || data.plan) {
        this.emit('analysis',{player:actor.name, kind, ...data})
      }
    }
    if (reply.muted) {
      const message = actor.name+' 发言超时，本次禁言。'
      this.emit('muted',{player:actor.name,message},message)
      return { action:'pass', target:null, message:'', muted:true }
    }
    const target = Number(reply.target) - 1
    const after = Number(reply.explodeAfter) - 1
    const cancelling = reply.cancelPlan === true || (kind === 'pk_plan' && action === 'cancel')
    if (canPlan && this.interrupts.has(i) && cancelling) {
      this.interrupts.delete(i)
      this.emit('explosion_expired',{player:actor.name,message:actor.name+' 主动取消自爆计划。'})
    }
    if (!cancelling && (canExplode || kind === 'wolf') && Number(reply.explodeAfter)) {
      if (canPlan && g.players[after]?.alive) {
        if (this.interrupts.has(i) && this.interrupts.get(i) !== after) {
          this.emit('explosion_expired',{player:actor.name,message:actor.name+' 改变了自爆时机，原计划取消。'})
        }
        this.interrupts.set(i, after)
      } else {
        this.emit('explosion_expired',{player:actor.name,message:actor.name+' 的自爆计划无效：目标已出局或发言阶段已结束。'})
      }
    }
    let message = textOf(reply.message)
    if (speechLimits.has(kind)) {
      message = inGame(message) ? clip(message, speechLimits.get(kind)) : '发言违规，本次禁言。'
    }
    return {
      action: canExplode && action === 'explode' ? action : actions.includes(action) ? action : 'pass',
      target: targets.includes(target) ? target : null,
      message, thought, stance:textOf(reply.stance),
    }
  }

  async night() {
    const g = this.g
    this.emit('night_start', getDisplayState(g), '天黑请闭眼。')
    const alive = everyone(g)
    const guard = this.find('guard')
    let guarded = null
    if (guard !== -1) {
      const a = await this.ask(guard,'guard','请选择今晚守护的玩家，可守自己，不能连续守同一人。',['guard','pass'],alive.filter(i => i !== g.guardLast))
      if (a.action === 'guard') guarded = a.target
      this.emit('guard_action',{player:this.name(guard),target:this.name(guarded) || null})
    }

    const pack = wolves(g)
    const suggestions = []
    for (const i of pack) {
      const a = await this.ask(i,'wolf','与队友密谈，在 message 中简述意见。选择袭击目标 kill 或空刀 pass。按多数决定，平票以座号靠前的狼人的有效提议为准。',['kill','pass'],alive)
      const vote = a.action === 'kill' ? a.target : null
      suggestions.push(vote)
      const message = a.message || (vote === null ? '我建议今晚空刀。' : '我建议今晚袭击' + this.name(vote)+'。')
      if (pack.length > 1) this.emit('wolf_chat',{player:this.name(i),message})
      for (const j of pack) if (i !== j) g.players[j].inbox.push(this.name(i)+' 狼队密谈：'+message+'，选择：'+(this.name(vote) || '空刀'))
    }
    const target = suggestions.slice().sort((a,b) => suggestions.filter(x => x === b).length - suggestions.filter(x => x === a).length)[0] ?? null
    this.emit('wolf_action',{player:pack.length===1?this.name(pack[0]):undefined,target:this.name(target) || null})
    for (const i of pack) g.players[i].inbox.push('狼队最终选择：'+(this.name(target) || '空刀'))

    const witch = this.find('witch')
    let save = false
    let poison = null
    if (witch !== -1 && (g.antidote || g.poison)) {
      const canSave = g.antidote && target !== null && target !== guarded && (witch !== target || (g.round === 1 && g.witchSelf === 'first'))
      const clue = !g.antidote ? '解药已用，今晚不告知袭击目标。'
        : target === null || target === guarded ? '今晚没有可救目标。'
        : '今晚被袭击的是：'+this.name(target)
      const actions = ['pass']
      if (canSave) actions.push('save')
      if (g.poison && alive.some(j=>j!==witch)) actions.push('poison')
      const a = await this.ask(witch,'witch',clue+' 使用解药 save 无需编号；使用毒药 poison 需指定编号；两者不可同时使用，不可毒自己。',actions,alive.filter(j=>j!==witch))
      save = a.action === 'save'
      if (a.action === 'poison' && a.target !== witch) poison = a.target
      this.emit('witch_decision',{witch:this.name(witch),known:g.antidote, saved:save, wolfTarget:g.antidote ? this.name(target) || null : null, killTarget:this.name(poison) || null})
    }
    g.pending = engine.resolveNight(g,{ guard:guarded, target, save, poison })
    const seer = this.find('seer')
    if (seer !== -1) {
      const a = await this.ask(seer,'seer','查验其他一名存活玩家的阵营。',['inspect'],alive.filter(i => i !== seer))
      if (a.target !== null && a.action === 'inspect') {
        const result = g.players[a.target].party
        this.emit('seer_action',{player:this.name(seer),target:this.name(a.target),result})
        g.players[seer].inbox.push('第'+g.round+'夜查验：'+this.name(a.target)+(result === 'werewolf'?' 属于狼人阵营':' 属于好人阵营'))
      }
    }
    g.phase = 'day'
  }

  async transfer(i) {
    const g = this.g
    if (g.mayor !== i) return
    const a = await this.ask(i,'badge','你是离任警长。移交警徽 give 或撕毁 destroy。',['give','destroy'],everyone(g).filter(j => !g.pending.some(d => d.index === j)))
    g.mayor = a.action === 'give' ? a.target : null
    const to = this.name(g.mayor)
    this.emit('mayor_successor',{from:this.name(i), to:to || null},to ? this.name(i)+' 将警徽交给 '+to : this.name(i)+' 撕毁了警徽')
  }

  async death(i, cause) {
    await this.resolveDeaths([{index:i,cause}])
  }

  async resolveDeaths(deaths) {
    const g = this.g
    const victims = deaths.filter(d => g.players[d.index].alive)
    // Commit the entire batch before selecting any shot or badge target.
    for (const {index} of victims) {
      g.players[index].alive = false
      g.lastDeath = index
    }
    const out = [...victims]
    for (const {index:i, cause} of victims) {
      const p = g.players[i]
      if (!['hunter','wolf_king'].includes(p.role) || !['wolf','vote'].includes(cause)) continue
      const remaining = everyone(g)
      if (!remaining.length) break
      const a = await this.ask(i,'shoot','你已出局。可以开枪带走一人，也可不开枪。',['shoot','pass'],remaining)
      const victim = a.action === 'shoot' ? a.target : null
      const message = roleNames[p.role]+p.name+(victim === null ? ' 没有开枪' : ' 开枪带走了 '+this.name(victim))
      this.emit('hunter_shot',{player:p.name, target:this.name(victim) || null,message},message)
      if (victim !== null) {
        g.players[victim].alive = false
        out.push({index:victim,cause:'shot'})
      }
    }
    for (const [wolf,target] of this.interrupts) {
      if (g.players[wolf].alive && g.players[target].alive) continue
      this.interrupts.delete(wolf)
      const message = this.name(wolf)+' 的自爆计划失效：'+this.name(g.players[wolf].alive ? target : wolf)+' 已出局。'
      this.emit('explosion_expired',{player:this.name(wolf),message})
    }
    if (engine.checkWin(g)) {
      this.expirePlans('对局已结束')
      return
    }
    for (const {index} of out) await this.transfer(index)
    for (const {index, cause} of victims) {
      if (cause === 'vote' || (g.round === 1 && ['wolf','poison'].includes(cause))) {
        await this.speak(index,'last_words','请发表遗言。',false)
      }
    }
  }

  async explode(i, scheduled = false) {
    const g = this.g
    const p = g.players[i]
    if (!p.alive || !engine.isWolf(p.role)) return
    this.interrupts.delete(i)
    if (this.electing) g.mayor = null
    if (scheduled && g.enableThoughts) {
      this.emit('thought',{player:p.name,kind:'explode',thought:neutralNote,source:'neutral'})
    }
    const message = p.name+' 自爆出局。'+(this.electing?'警徽流失。':'')+'今天的讨论和投票结束。'
    this.emit('explosion',{player:p.name, duringElection:this.electing,message},message)
    // An election happens before the death notice. Resolve the suicide and
    // the concealed night victims in one batch, including any hunter shot.
    if (this.electing) await this.dawn([{index:i,cause:'explode'}])
    else await this.death(i,'explode')
    if (!isOver(g)) this.nextNight()
  }

  async speak(i, kind, prompt, canInterrupt = true) {
    const g = this.g
    const a = await this.ask(i,kind,prompt+' 在 message 中发言。发言立场 stance 选 attack、defense、analysis、pass。',['speak','pass'],[],canInterrupt)
    if (a.action === 'explode') {
      await this.explode(i)
      return false
    }
    if (a.action === 'speak' && a.message) {
      this.emit(kind,{ player:this.name(i), stance:['attack','defense','analysis','pass'].includes(a.stance) ? a.stance : 'pass', message:a.message },this.name(i)+'：'+a.message)
    }
    return !canInterrupt || this.afterSpeech(i)
  }

  async afterSpeech(i) {
    const g = this.g
    for (const [wolf, after] of this.interrupts) {
      if (after === i && g.players[wolf].alive) {
        this.interrupts.delete(wolf)
        await this.explode(wolf,true)
        return false
      }
    }
    return true
  }

  async ballot(voters, targets, election) {
    const g = this.g
    const votes = []
    // Collect secret ballots before publishing any vote.
    for (const voter of voters) {
      if (!targets.length) continue
      const a = await this.ask(voter,election?'mayor_vote':'vote',election?'投票选警长。':'投票放逐一人。',['vote','pass'],targets,true)
      if (a.action === 'explode') {
        await this.explode(voter)
        return null
      }
      const target = a.action === 'vote' ? a.target : null
      votes.push({voter, target, message:voteMessage(target, a.message), thought:a.thought})
    }
    for (const { voter, target } of votes) {
      const label = this.name(target) || '弃票'
      const player = this.name(voter)
      const message = voteMessage(target, '')
      if (election) this.emit('mayor_vote',{voter:player, pick:label, message})
      else this.emit('vote',{player, target:label, weight:voter === g.mayor ? 1.5 : 1, message})
    }
    for (const { voter, target, message, thought } of votes) {
      const player = this.name(voter)
      const line = player + (election ? ' 选警长：' : ' 放逐投票：') + message
      if (thought || message !== voteMessage(target,'')) {
        this.emit('vote_reason',{player, election, message, privateNote:thought},line)
      } else {
        this.publish(line)
      }
    }
    return engine.leaders(votes,election?null:g.mayor)
  }

  async election() {
    const g = this.g
    this.electing = true
    this.emit('election_start',{message:'首夜结束，暂不公布昨夜死讯，开始竞选警长。'},'天亮，开始竞选警长。')
    const candidates = []
    const voters = []
    const declarations = []
    for (const i of everyone(g)) {
      const a = await this.ask(i,'mayor_candidacy','是否上警？选择 run 或 pass。',['run','pass'],[],true)
      if (a.action === 'explode') return this.explode(i)
      const runs = a.action === 'run'
      ;(runs ? candidates : voters).push(i)
      declarations.push({player:this.name(i),runs})
    }
    for (const data of declarations) this.emit('mayor_candidacy',data,data.player+(data.runs?' 上警':' 不上警'))
    for (const i of candidates) {
      const a = await this.ask(i,'campaign','竞选警长：发表竞选演说，所有人发言完毕后再统一确认退水。',['speak','pass'],[],true)
      if (a.action === 'explode') return this.explode(i)
      if (a.muted) { if (!await this.afterSpeech(i)) return; continue }
      const message = a.message || '我过。'
      this.emit('campaign',{player:this.name(i),message},this.name(i)+'：'+message)
      if (!await this.afterSpeech(i)) return
    }
    // Decide in secret after everyone has heard the same set of speeches.
    const running = []
    for (const i of candidates) {
      const a = await this.ask(i,'withdrawal','竞选演说结束。选择 stay 继续竞选，或 withdraw 退水。',['stay','withdraw','pass'],[],true)
      if (a.action === 'explode') return this.explode(i)
      if (a.action !== 'withdraw') running.push(i)
    }
    for (const i of candidates) {
      const message = this.name(i)+(running.includes(i)?' 继续竞选。':' 退水。')
      this.emit('withdrawal',{player:this.name(i),message},message)
    }
    voters.push(...candidates.filter(i => !running.includes(i)))
    let chosen = running.length === 1 ? running[0] : null
    if (running.length > 1) {
      const result = await this.ballot(voters,running,true)
      if (!result) return
      if (result.tied.length === 1) chosen = result.tied[0]
      else if (result.tied.length > 1) {
        const again = await this.pk(result.tied,voters,true)
        if (!again) return
        if (again.tied.length === 1) chosen = again.tied[0]
      }
    }
    g.mayor = chosen
    if (chosen !== null) this.emit('mayor_elected',{player:this.name(chosen)},this.name(chosen)+' 当选警长。')
    else this.announce('无人当选，警徽流失。')
    this.electing = false
  }

  async pk(tied, voters, election) {
    const names = tied.map(i => this.name(i))
    const message = names.join('、')+' 平票，依次进行加赛发言。'
    this.emit('runoff',{ tied:names, message },message)
    // Wolves outside the PK, or speaking after the trigger, otherwise
    // have no turn on which to revoke a scheduled explosion before it fires.
    for (const [wolf, after] of [...this.interrupts]) {
      if (!tied.includes(after) || !this.g.players[wolf].alive) continue
      if (tied.includes(wolf) && tied.indexOf(wolf) <= tied.indexOf(after)) continue
      const a = await this.ask(wolf,'pk_plan','平票加赛开始。选择 keep 保留预设自爆，或 cancel 取消旧计划。',['keep','cancel','pass'],[],true)
      if (a.action === 'explode') { await this.explode(wolf); return null }
    }
    for (const i of tied) {
      if (!await this.speak(i,'pk','平票加赛，请进行辩护。')) return null
    }
    const outside = voters.filter(i => !tied.includes(i))
    if (outside.length) return this.ballot(outside,tied,election)
    // Elections still require an eligible voter.
    const eligible = tied.filter(i=>voters.includes(i))
    if (election && !eligible.length) {
      this.announce('没有可投票的场外玩家，警徽流失。')
      return {tied:[], votes:0}
    }
    this.announce('没有场外投票人，由平票玩家互投；全弃票则无人出局，有票仍平票时才按座号裁决。')
    const result = await this.ballot(eligible,tied,election)
    // No valid votes means nobody is eliminated, even if the whole table is tied.
    if (!result) return null
    if (!result.votes) return {...result,tied:[]}
    if (result.tied.length <= 1) return result
    const seat = Math.min(...result.tied)
    this.announce('加赛按座号裁决，选中 '+this.name(seat)+'。')
    return {...result, tied:[seat]}
  }

  async dawn(additional = []) {
    const g = this.g
    // An exploding candidate is already announced. Suppress their night
    // death and its skills, while preserving all other first-night victims.
    const victims = new Map()
    for (const death of [...additional, ...g.pending]) {
      if (g.players[death.index].alive && !victims.has(death.index)) victims.set(death.index, death)
    }
    const deaths = [...victims.values()].filter(d => d.cause !== 'explode')
    g.pending = deaths
    const names = deaths.map(d => ({name:this.name(d.index)}))
    this.emit('dawn',{deaths:names},names.length ? '昨夜出局：'+names.map(d => d.name).join('、') : '平安夜')
    await this.resolveDeaths([...victims.values()])
    g.pending = []
  }

  async day() {
    const g = this.g
    if (g.round === 1 && g.electMayor) {
      await this.election()
      if (g.phase !== 'day') return
    }
    await this.dawn()
    if (isOver(g)) return
    g.speechesFinished = false
    const alive = everyone(g)
    let start = g.lastDeath === null ? alive[0] : (g.lastDeath + 1) % g.players.length
    let direction = 1
    if (g.mayor !== null) {
      const a = await this.ask(g.mayor,'direction','选择警左 left 或警右 right 开始发言，警长最后发言。',['left','right'],[],true)
      if (a.action === 'explode') return this.explode(g.mayor)
      direction = a.action === 'right' ? -1 : 1
      start = (g.mayor + direction + g.players.length) % g.players.length
    }
    const order = engine.order(g,start,direction)
    this.announce('第'+g.round+'天，发言顺序：'+order.map(i => this.name(i)).join(' → '))
    for (const i of order) {
      if (!await this.speak(i,'discussion','轮到你公开发言。')) return
    }
    g.speechesFinished = true
    let result = await this.ballot(alive,alive,false)
    if (!result) return
    if (result.tied.length > 1) {
      result = await this.pk(result.tied,alive,false)
      if (!result) return
    }
    if (result.tied.length === 1) {
      const i = result.tied[0]
      const p = g.players[i]
      this.emit('elimination',{player:p.name, role:p.role, votes:result.votes},p.name+' 被放逐。')
      await this.death(i,'vote')
    } else {
      this.emit('no_elimination',{},'无人被放逐。')
    }
    if (!isOver(g)) this.nextNight()
  }

  expirePlans(reason) {
    for (const [actor, target] of this.interrupts) {
      const message = this.name(actor)+' 等待 '+this.name(target)+' 发言的自爆计划失效：'+reason+'。'
      this.emit('explosion_expired',{player:this.name(actor),message})
    }
    this.interrupts.clear()
  }

  nextNight() {
    this.expirePlans('白天已经结束')
    this.g.speechesFinished = false
    this.g.round++
    this.g.phase = 'night'
  }
}
