import { assignCast as castModels } from './wolfRecording.js'
import { monologue } from '../../../games/avalon/monologue.js'
// A second seat using the exact same version gets a separate on-air label.
export function assignCast(players) {
  const counts=new Map()
  return castModels(players).map(person=>{
    const id=person.model || person.name
    const n=(counts.get(id) || 0)+1
    counts.set(id,n)
    return n===1 ? person : {...person,label:person.label+'·'+n}
  })
}
export const phases={
  game_start:'开场阵容',lady_used:'湖中仙女',propose:'队长组队',speak:'圆桌讨论',team_vote:'公开表决',
  team_approved:'组队通过',team_rejected:'组队否决',quest_result:'任务结算',
  assassination:'最终刺杀',game_end:'终局揭晓',model_pass:'规则代行',
  provider_error:'渠道错误',budget_warning:'预算预警',budget_exceeded:'预算耗尽',
  game_paused:'对局暂停',game_resumed:'恢复对局',error:'调用异常',
}
export const endings={
  assassination_hit:'刺客命中梅林',assassination_miss:'梅林逃过刺杀',
  five_rejections:'五次否决',three_failed_quests:'三次任务失败',stopped_by_user:'手动结束',
  token_budget:'预算耗尽',provider_error:'渠道错误',max_rounds:'达到轮次上限',
}

// Only public fields enter a replay. Never copy the final DB roster backwards.
export function buildFrames(events) {
  const frames=[]
  let votes=[]
  for (const event of events) {
    const {type}=event
    // fallback_warning is for live operators and the event log only. Keep it
    // out of every playback frame, including recordings of secret quests.
    if (!Object.hasOwn(phases,type)) continue
    const frame={type,round:event.round,message:event.message,fallback:!!event.fallback}
    if (type==='game_start') {
      frame.gameId=event.gameId
      frame.players=(event.players || []).map(({name,model})=>({name,model}))
      if (event.ladyHolder) frame.ladyHolder=event.ladyHolder
    } else if (type==='lady_used') {
      frame.holder=event.holder
      frame.target=event.target
      frame.player=event.player
      frame.message=event.holder+'号使用湖中仙女查验了'+event.target+'号。'
    } else if (type==='game_end') {
      frame.winner=event.winner
      frame.reason=event.reason
      frame.players=(event.players||[]).map(({name,model,role,party})=>({name,model,role,party}))
    } else if (type==='quest_result') {
      frame.team=event.team
      frame.leader=event.leader
      frame.failCount=event.failCount
      frame.message='任务 '+event.round+' · '+(event.team || []).join('、')+' · '+event.failCount+' 张失败票。'+(event.success?'任务成功。':'任务失败。')
      frame.success=event.success
    } else if (type==='assassination') {
      frame.target=event.target
    } else if (type==='model_pass') {
      if (event.kind==='quest') frame.message='本次任务含规则代投，票型保密。'
    } else {
      frame.player=event.player
      frame.thought=monologue(event.thought)
      if (type==='propose') {
        votes=[]
        frame.leader=event.leader
        frame.team=event.team
        frame.rejections=event.rejections
      }
      if (type==='team_vote') {
        frame.approve=event.approve
        // All public ballots share a single reveal, before reasons are read.
        if (event.votes) votes=event.votes.map(({player,approve})=>({player,approve}))
        else votes.push({player:event.player,approve:event.approve})
        frame.votes=votes
      }
      if (['team_approved','team_rejected'].includes(type)) {
        frame.votes=votes
        frame.yes=event.yes
        frame.no=event.no
        frame.rejections=event.rejections
      }
    }
    frames.push(frame)
  }
  return frames
}
export function situation(events) {
  const state={round:1,leader:'',team:[],quests:[],rejections:0}
  for (const e of events) {
    if (e.type==='game_start' && e.ladyHolder) state.ladyHolder=e.ladyHolder
    if (e.type==='lady_used') state.ladyHolder=e.target
    if (e.type==='propose') {
      state.round=e.round
      state.leader=e.leader
      state.team=e.team
      state.rejections=e.rejections || 0
    }
    if (e.type==='team_rejected') state.rejections=e.rejections
    if (e.type==='quest_result') {
      state.quests.push(e)
      state.rejections=0
    }
  }
  return state
}

export function subtitles(text) {
  return text.split(/(双败|梅林|莫甘娜|刺客|脏车|任务票|发车|车队|纯洁车|连环车|信息位|否决|赞成|反对|失败|成功|派西维尔|刺杀|抗推位)/g).map((word,i)=>({
    word,color:i%2===0?'':/刺杀|刺客|脏车|否决|反对|失败/.test(word)?'#ff8585':/成功|纯洁车|赞成/.test(word)?'#6ef3bd':'#ffdb81',
  }))
}

// Public metrics only: a successful mission as captain is worth 3 points;
// each 50 code points of debate adds one, capped at 2. Seat order breaks ties.
export function awards(events,players,winner) {
  const stats=players.map(p=>({...p,wins:0,words:0,accusers:new Set()}))
  const roster=new Map(stats.map(p=>[p.name,p]))
  for (const e of events) {
    if (e.fallback) continue
    const captain=roster.get(e.leader)
    if (e.type==='quest_result' && e.success && captain) captain.wins++
    const actor=roster.get(e.player)
    if (!actor || !['propose','speak','team_vote'].includes(e.type)) continue
    const text=(e.message||'').replace(/^\d+号.*?[:：。]/u,'')
    actor.words+=Array.from(text).length
    for (const [,seat,other] of text.matchAll(/(?:怀疑|不信|质疑|怀疑是)\s*(\d+)号|(\d+)号(?:可疑|像坏人|是坏人|有问题)/gu)) {
      const target=stats[(seat || other)-1]
      if (target && target!==actor) target.accusers.add(actor.name)
    }
  }
  const score=p=>p.wins*3+Math.min(2,Math.floor(p.words/50))
  const mvp=stats.filter(p=>p.party===winner).sort((a,b)=>score(b)-score(a)||b.words-a.words)[0]
  const captain=stats.filter(p=>p.wins).sort((a,b)=>b.wins-a.wins)[0]
  const actor=winner==='evil' && stats.filter(p=>p.party==='evil' && p.accusers.size<=players.length/2)
    .sort((a,b)=>a.accusers.size-b.accusers.size)[0]
  const result=[
    ['MVP',mvp,mvp && (score(mvp)?score(mvp)+' 分':mvp.words?mvp.words+' 字':'胜方成员')],
    ['最佳队长',captain,captain && captain.wins+' 次成功'],
  ]
  if (actor) result.push(['最佳演员',actor,actor.accusers.size+' 人质疑'])
  return result
}
