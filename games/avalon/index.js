import { setTimeout as wait } from 'node:timers/promises'
import { ProviderFailure, BudgetExceeded } from '../../core/game-limits.js'
import * as rules from './engine.js'
import { seatNames } from './seats.js'
import { decide, validateReply } from './prompts.js'
export { defaultTokenBudget, defaultHistoryRounds } from './budget.js'
export { validateOptions } from './engine.js'

export const id='avalon'
export const name='阿瓦隆'
export const description='5–10 人秘密身份，组队做任务，善良方做成三次任务还要防刺客指认梅林。'
export const defaultConfig={
  playerCount:9,model:'claude-sonnet-4-6',enableThoughts:false,discussionRounds:1,
  includeMordred:false,includeOberon:false,includeLady:false,
}
export function setup(options={}) {
  const config={...defaultConfig,...options}
  rules.validateOptions(config)
  const g=rules.createGame(config.names ?? seatNames(config,config.playerCount),config)
  g.decide=options.decide || decide
  g.privateSessions=true
  // The runner constructs a new referee each phase. Keep counts on the game, by seat.
  g.fallbacks=g.players.map(()=>({streak:0,warnings:0}))
  return g
}
export const isOver=g=>g.phase==='done'
export function forceEnd(g,reason) {
  g.phase='done'
  g.winner='draw'
  g.winReason=reason
}
export function getDisplayState(g) {
  return {round:g.round,phase:g.phase,leader:g.players[g.leader].name,rejections:g.rejections,
    ...(g.includeLady ? {ladyHolder:g.ladyHolder} : {}),
    questResults:g.questResults,team:g.team.map(i=>g.players[i].name)}
}

// Count only explicit suspicions in this assassin's own public speeches.
// Never infer a model action from an unparseable reply.
export function fallbackTarget(g,i) {
  const score=g.players.map(()=>0)
  for (const event of g.log) {
    if (event.player!==g.players[i].name || !['propose','speak','team_vote'].includes(event.type)) continue
    for (const [,before,after] of event.message.matchAll(/(?:怀疑(?:是|对象是)?|猜|认为|像是|盯上)\s*(\d{1,2})号|(\d{1,2})号(?:最像|像|疑似|很像|可能是|就是)梅林/g)) {
      const seat=before || after
      if (seat && g.players[seat-1]) score[seat-1]++
    }
  }
  const pool=g.players.filter(p=>p.party==='good')
  return pool.sort((a,b)=>score[b.index]-score[a.index] || a.index-b.index)[0].index+1
}

function fallback(g,i,task) {
  if (task.kind==='propose') {
    const seats=g.players.map(p=>p.index+1).filter(n=>n!==i+1)
    return {action:'propose',targets:[i+1,...seats.slice(0,task.size-1)].sort((a,b)=>a-b)}
  }
  if (task.kind==='team_vote') return {action:'reject'}
  if (task.kind==='quest') return {action:'quest_success'}
  if (task.kind==='assassinate') return {action:'assassinate',target:fallbackTarget(g,i)}
  return {action:'speak'}
}

class Referee {
  constructor(game,{onEvent=()=>{},checkPause=async()=>{}}={}) {
    this.g=game
    this.onEvent=onEvent
    this.checkPause=checkPause
  }

  emit(type,data,round=this.g.round) {
    const event={type,round,...data}
    this.g.log.push(event)
    this.onEvent(event)
    if (data.message && type!=='fallback_warning') this.g.history.push('任务'+round+'：'+data.message)
  }

  async ask(i,kind,actions,prompt,extra={}) {
    const g=this.g
    await this.checkPause()
    while (g.nextRequest>Date.now()) {
      await wait(Math.min(100,g.nextRequest-Date.now()))
      await this.checkPause()
    }
    g.nextRequest=Date.now()+g.intervalMs
    const task={kind,actions,prompt,count:g.players.length,seat:i+1,...extra}
    const counter=g.fallbacks[i]
    try {
      let raw=await g.decide(g,i,task)
      await this.checkPause()
      let reply
      try {
        reply=validateReply(raw,task)
      } catch (error) {
        // HTTP replies are validated and retried inside decide. A scripted
        // seat returns raw output and needs the same single correction.
        if (kind!=='lady' || !error.correction || g.decide===decide) throw error
        raw=await g.decide(g,i,{...task,prompt:prompt+' 上次输出错误：'+error.correction})
        await this.checkPause()
        reply=validateReply(raw,task)
      }
      counter.streak=0
      return g.enableThoughts ? reply : {...reply,thought:undefined}
    } catch (e) {
      g.signal?.throwIfAborted()
      if (g.hideProviderMessages && e.providerDetail) delete e.providerDetail.providerMessage
      if (e instanceof ProviderFailure || e instanceof BudgetExceeded || e.message==='GAME_STOPPED') throw e
      // A mandatory inspection has no legal pass or substitute target.
      if (kind==='lady') throw new Error('湖中仙女：'+(i+1)+'号未能提交有效查验目标，对局中止。')
      counter.streak++
      if (counter.streak%3===0 && counter.warnings<3) {
        counter.warnings++
        // Do not forward the exception, diagnostic payload, prompt or decision.
        const model=g.players[i].model.split(/[?#]/)[0]
        this.emit('fallback_warning',{seat:i+1,model,streak:counter.streak,
          message:(i+1)+'号（'+model+'）已连续 '+counter.streak+' 次由规则代行，请检查模型渠道与公开记录。'})
      }
      const reason=e.correction || (e.status?'服务商错误 '+e.status:e.name==='TimeoutError'?'请求超时':'模型调用失败')
      return {...fallback(g,i,task),fallback:true,reason,detail:e.providerDetail}
    }
  }

  publish(i,reply,type,extra={}) {
    const player=this.g.players[i].name
    if (reply.fallback) this.emit('model_pass',{...reply.detail,player,kind:type,reason:reply.reason,
      message:player+' '+reply.reason+'，本次采用规则兜底。'})
    const text=reply.message || '本次未提供有效发言。'
    this.emit(type,{player,message:(i+1)+'号：'+text,thought:reply.thought,fallback:!!reply.fallback,...extra})
  }

  async propose() {
    const g=this.g, i=g.leader, size=rules.questSize(g.players.length,g.round-1)
    const r=await this.ask(i,'propose',['propose'],'请提出恰好'+size+'人的队伍，targets 填座号数组，并解释选人理由。',{size})
    g.team=r.targets.map(n=>n-1)
    const team=g.team.map(t=>g.players[t].name)
    this.publish(i,r,'propose',{team,leader:g.players[i].name,rejections:g.rejections,
      message:(i+1)+'号队长提队 ['+r.targets.join('、')+']。'+(r.message||'按规则代选。')})
    g.proposalHistory=Object.freeze(g.history.slice())
    g.phase=g.discussionRounds?'discuss':'team_vote'
  }

  async discuss() {
    const g=this.g
    for (let k=1;k<=g.players.length;k++) {
      const i=(g.leader+k)%g.players.length
      const r=await this.ask(i,'discuss',['speak'],'轮到你讨论本次车队，明确表态、说理由并回应前面的玩家。')
      this.publish(i,r,'speak')
    }
    g.phase='team_vote'
  }

  async team_vote() {
    const g=this.g, history=g.proposalHistory, votes=[]
    const discussion=Object.freeze(g.history.slice(history.length))
    // Reveal the frozen tally only after every player has committed.
    for (const p of g.players) {
      const reply=await this.ask(p.index,'team_vote',['approve','reject'],'请独立决定批准或否决本次车队，message 只写理由。',{history,discussion})
      votes.push({voter:p.index,approve:reply.action==='approve',reply})
    }
    const leader=g.players[g.leader].name
    const revealed=votes.map(({voter,approve})=>({player:g.players[voter].name,approve}))
    for (const {voter,approve,reply} of votes) {
      this.publish(voter,reply,'team_vote',{votes:revealed,approve,message:(voter+1)+'号'+(approve?'赞成':'反对')+'：'+(reply.message||'按规则代投。')})
    }
    const approved=rules.applyTeamVote(g,votes)
    const yes=votes.filter(v=>v.approve).length
    this.emit(approved?'team_approved':'team_rejected',{leader,yes,no:votes.length-yes,rejections:g.rejections,
      message:yes+'票赞成，'+(votes.length-yes)+'票反对。'+(approved?'组队通过。':'组队被否决，累计'+g.rejections+'次。')})
  }

  async quest() {
    const g=this.g, ballots=[]
    let substituted=false
    for (const i of g.team) {
      const actions=g.players[i].party==='good'?['quest_success']:['quest_success','quest_fail']
      const r=await this.ask(i,'quest',actions,'秘密提交任务票。不要说明理由。')
      ballots.push(r.action==='quest_success')
      substituted ||= !!r.fallback
    }
    // Even a fallback is anonymous: no player, position, ballot or individual note.
    if (substituted) this.emit('model_pass',{kind:'quest',message:'本次任务含规则代投，票型保密。'})
    const result=rules.resolveQuest(g,ballots)
    this.emit('quest_result',{...result,fallback:substituted,
      message:'任务'+result.round+'：'+result.team.join('、')+'，'+result.failCount+' 张失败票，任务'+(result.success?'成功':'失败')+'。'},result.round)
    if (g.phase==='propose') g.round++
  }

  async lady() {
    const g=this.g, holder=g.ladyHolder, round=g.round
    const eligible=rules.ladyTargets(g)
    const reply=await this.ask(holder-1,'lady',['lady_inspect'],
      '请使用湖中仙女，target 只能选 '+eligible.join('、')+' 号。可附不超过100字的公开说明，查验后才能获知阵营。',{eligible})
    rules.applyLady(g,holder,reply.target)
    this.emit('lady_used',{holder,target:reply.target,player:g.players[holder-1].name,
      message:holder+'号使用湖中仙女查验了'+reply.target+'号。'+(reply.message || '')},round)
  }

  async assassinate() {
    const g=this.g,i=g.players.findIndex(p=>p.role==='assassin')
    const r=await this.ask(i,'assassinate',['assassinate'],'三次任务成功。指认梅林，target 填其他玩家的座号，说明你的判断。')
    const target=g.players[r.target-1]
    // The actor's identity is revealed on game_end, never on an earlier frame.
    this.emit('assassination',{target:target.name,seat:r.target,fallback:!!r.fallback,
      message:'刺杀目标：'+r.target+'号。'+(r.message||'按规则代选。')})
    if (r.fallback) this.emit('model_pass',{kind:'assassinate',message:'刺杀指认采用规则兜底。'})
    rules.resolveAssassination(g,r.target-1)
  }
}

// 5 × (5 proposals × 3 phases + 1 quest) + 3 inspections + 1 assassination = 84 < 90.
export function getCurrentPhase(game) {
  if (isOver(game)) return null
  const name=game.phase
  return {name,execute:(g,ctx)=>new Referee(g,ctx)[name]()}
}
