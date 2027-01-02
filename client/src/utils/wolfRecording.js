import { monologue, neutralNote } from '../../../games/werewolf/monologue.js'

// Match the model component, not its provider or arbitrary substrings.
const brands = [
  [/^(?:claude|sonnet|opus|haiku)(?=$|[-_. :]|\d)/i,'CLAUDE',0,'#ff9468'],
  [/^(?:deepseek|深度求索)(?=$|[-_. :]|\d)/i,'DEEPSEEK',1,'#7abaff'],
  [/^gemini(?=$|[-_. :]|\d)/i,'GEMINI',2,'#c5a4ff'],
  [/^(?:kimi|moonshot)(?=$|[-_. :]|\d)/i,'KIMI',3,'#ff95df'],
  [/^(?:chat[- _]?gpt|gpt|o[134])(?=$|[-_. :]|\d)/i,'GPT',4,'#56f8bd'],
  [/^grok(?=$|[-_. :]|\d)/i,'GROK',5,'#ffcf67'],
  [/^(?:(?:z-)?glm|智谱)(?=$|[-_. :]|\d)/i,'GLM',6,'#7aebff'],
  [/^(?:doubao|豆包)(?=$|[-_. :]|\d)/i,'豆包',7,'#ff7f97'],
  [/^(?:qwen|通义)(?=$|[-_. :]|\d)/i,'QWEN',8,'#d8fa72'],
]

function identify(player) {
  const id = (player.model || player.name).split('/').at(-1).trim()
  const brand = brands.find(([regex])=>regex.test(id))
  const hash = Array.from(id).reduce((n,c)=>(n*31+c.codePointAt(0))>>>0,0)
  const [,label,sprite,color] = brand || [null,Array.from(id).slice(0,8).join('').toUpperCase(),9+hash%7,'#b5ccda']
  return {id,label,sprite,color,hash,known:!!brand}
}

function outfit(p,index,look) {
  const {label,sprite,color}=look
  const seat=index+1
  return {...p,seat,label,color,style:{
    '--model':color, '--x':(sprite%4)*100/3+'%', '--y':Math.floor(sprite/4)*100/3+'%',
  }}
}

export function castMember(p,index) {
  return outfit(p,index,identify(p))
}

export function assignCast(players) {
  const looks = new Map()
  for (const p of players) looks.set(p.model || p.name,identify(p))
  const entries = [...looks].sort(([a],[b])=>a.localeCompare(b))
  const reserved = new Set(entries.filter(([,v])=>v.known).map(([,v])=>v.sprite))
  const colors = new Set()
  const labels = new Set()
  const familyOf = id => id.match(/(?:^|[-._ ])(sonnet|opus|haiku)(?=$|[-._ 0-9])/i)?.[1]?.toUpperCase()
  for (const [,look] of entries) {
    const {id,hash}=look
    if (!look.known) {
      // Use spare characters first, then unused brand characters in a custom lobby.
      while (reserved.has(look.sprite) && reserved.size<16) look.sprite=(look.sprite+1)%16
      reserved.add(look.sprite)
      let hue = (hash%16)*22.5
      while (colors.has(hue) && colors.size<16) hue=(hue+157.5)%360
      colors.add(hue)
      look.color='hsl('+hue+' 92% 74%)'
    }
    const siblings=entries.filter(([,v])=>v.known && v.sprite===look.sprite && v!==look)
    if (look.known && siblings.length) {
      const family=familyOf(id)
      const version=id.match(/\d+(?:[._-]\d{1,2}\b)?/)?.[0].replace(/[_-]/g,'.')
      const words=id.split(/[-_. ]/).filter(w=>/^(pro|flash|mini|plus|lite|max|chat|reasoner)$/i.test(w))
      const short=(family || words.at(-1) || look.label).toUpperCase()
      const sameFamily = family && siblings.some(([,other])=>familyOf(other.id)===family)
      look.label=sameFamily && version ? family+' '+version : short
      if (version && !family) look.label=(short.slice(0,4)+version).slice(0,8)
    }
    const base=look.label
    for(let i=2;labels.has(look.label);i++) look.label=base.slice(0,6)+'·'+i
    labels.add(look.label)
  }
  return players.map((p,i)=>outfit(p,i,looks.get(p.model || p.name)))
}

export const wolf = p => ['werewolf','wolf_king'].includes(p?.role)
export const faction = p => wolf(p) ? '狼' : p.role === 'villager' ? '民' : '神'

const actions = {
  wolf:'wolf_chat', guard:'guard_action', seer:'seer_action', witch:'witch_decision',
  badge:'mayor_successor', shoot:'hunter_shot',
}

// Keep raw event order for the inspector. A declaration may be revealed
// several decisions later, so match by player and phase, not just adjacency.
export const consistencyLabels = {match:'言行一致', flip:'改票'}

// Freeze the comparison at the actual ballot, before delayed reasons or PK.
export function annotateEvents(events, players = []) {
  const pending = new Map(), positions = new Map(), ballots = new Map()
  const speech = new Set(['discussion','campaign','mayor_speech','last_words','pk'])
  let round
  return events.map(e => {
    if (e.type === 'game_start' && e.players?.length) players = e.players
    if ((e.round != null && e.round !== round) || e.type === 'night_start') {
      round = e.round
      pending.clear()
      positions.clear()
      ballots.clear()
    }
    const player = e.player || e.voter
    if (e.type === 'analysis' && speech.has(e.kind)) pending.set(player,e)
    if (['muted','model_pass','thought'].includes(e.type)) pending.delete(player)
    if (speech.has(e.type)) {
      const data = pending.get(player)
      pending.delete(player)
      const analysis = data?.kind === e.type ? data : e.analysis
      positions.set(player,analysis?.suspect || 0)
      if (analysis) {
        const {suspect,trust,plan} = analysis
        return {...e, analysis:{suspect,trust,plan}}
      }
    }
    if (e.type === 'vote' || e.type === 'mayor_vote') {
      const target = e.targetName ?? e.target ?? e.pick
      const seat = players.findIndex(p => p.name === target) + 1 || Number(String(target).replace(/号$/,''))
      const suspect = positions.get(player)
      const validSeat = Number.isInteger(seat) && seat >= 1 && seat <= players.length
      const consistency = !validSeat || !suspect ? 'unknown' : suspect === seat ? 'match' : 'flip'
      ballots.set(player,consistency)
      return {...e,consistency}
    }
    if (e.type === 'vote_reason') {
      const consistency = ballots.get(player) || 'unknown'
      ballots.delete(player)
      return {...e,consistency}
    }
    return e
  })
}

export function buildFrames(events, players = []) {
  const frames = []
  const pending = new Map()
  const placeholders = new Set()
  for (const event of annotateEvents(events,players)) {
    if (['fact_check','analysis','provider_attempt_error','witch_save','witch_kill'].includes(event.type)) continue
    if (event.type === 'thought') {
      const text = monologue(event.thought || event.message)
      if (event.source==='neutral' || text === neutralNote) placeholders.add(event.player)
      if (text && text !== neutralNote && event.source !== 'neutral') {
        const thought = Array.from(text).slice(0,120)
        frames.push({...event, thought:thought.join(''), duration:Math.max(2500,thought.length*125)})
        pending.set(event.player,{kind:event.kind})
      }
      continue
    }
    const type = event.type
    let name = event.playerName || event.player || event.witch || event.from
    if (!name && type === 'seer_action') name = [...pending].find(([,v])=> !v.kind || v.kind==='seer')?.[0]
    if (type==='wolf_action' && !name) {
      name = [...pending].find(([,v])=>v.kind==='wolf')?.[0]
    }
    if (type === 'explosion_expired') {
      pending.delete(name)
      placeholders.delete(name)
    }
    const item = pending.get(name)
    const dramatic = type === 'explosion' || (type === 'hunter_shot' && event.target)
    const match = item && ((type === 'wolf_action' && item.kind==='wolf') || dramatic || (actions[item.kind] || item.kind) === type ||
      (!item.kind && !['vote','mayor_vote','vote_reason'].includes(type)))
    const placeholder = dramatic && placeholders.has(name)
    if (name) placeholders.delete(name)
    if (match || type === 'muted') pending.delete(name)
    if (type === 'night_start' || type === 'explosion') {
      pending.clear()
      placeholders.clear()
    }
    const raw = monologue(event.privateNote)
    const note = (raw !== neutralNote && raw) || ''
    const key = {night_start:'入夜',dawn:'天亮',explosion:'自爆',hunter_shot:event.target?'开枪':''}[type]
    if (key) {
      frames.push({...event, cut:key, privateNote:''})
      if (type === 'night_start' || (type === 'dawn' && !event.deaths?.length)) continue
    }
    frames.push({...event, playerName:event.playerName || (match ? name : undefined), privateNote:Array.from(note).slice(0,type==='vote_reason' ? 120 : 50).join('') || (placeholder ? neutralNote : '')})
  }
  return frames
}

export function situation(events) {
  const dead = new Set(), checks = []
  let mayor = '', night = false, day = 0, antidote = true, poison = true, tied = []
  for (const e of events) {
    if (e.cut && e.type !== 'night_start' && e.type !== 'dawn') continue
    if (e.type === 'night_start') { night=true; day=e.round || day+1; tied=[] }
    if (e.type === 'election_start') night=false
    if (e.type === 'explosion') {
      dead.add(e.player)
      tied=[]
      if(e.duringElection) mayor=''
    }
    if (e.type === 'hunter_shot' && e.target) dead.add(e.target)
    if (e.type === 'dawn') {
      night=false
      if (e.cut) continue
      for (const d of e.deaths || []) dead.add(d.name)
    }
    if (e.type === 'runoff') tied=e.tied || []
    if (['no_elimination','elimination'].includes(e.type)) tied=[]
    if (e.type === 'elimination') dead.add(e.player)
    if (e.type === 'mayor_elected') { mayor=e.player; tied=[] }
    if (e.type === 'narrator' && /无人当选|警徽流失/.test(e.message)) tied=[]
    if (e.type === 'wolf_action') tied=[]
    if (e.type === 'mayor_successor') mayor=e.to || ''
    if (e.type === 'witch_decision') {
      if (e.saved || e.known === false) antidote=false
      if (e.killTarget) poison=false
    }
    if (e.type === 'seer_action' && e.target) checks.push({name:e.target, wolf:e.result==='werewolf'})
  }
  if (dead.has(mayor)) mayor=''
  return {dead,mayor,night,day,tied,antidote,poison,checks}
}

const keywords = /(查杀|金水|自爆|悍跳|表水|抗推|倒钩|冲锋|警徽流|退水|银水|聊爆|警上|警下|平安夜|狼王|上警|撕徽|空刀|金刚狼|自证|对跳|自刀|归票|狼坑|警徽)/g
export function subtitles(text) {
  return text.split(keywords).map((word,i)=>({
    word, color:i%2===0 ? '' : /查杀|自爆|悍跳|抗推|倒钩|冲锋|聊爆|狼|刀/.test(word) ? '#ff8089'
      : /金水|银水|表水|平安夜|自证/.test(word) ? '#6bffd3' : '#ffd073',
  }))
}

export function awards(events,seats,winner) {
  const stats = seats.map(p=>({...p,words:0,heat:0,score:0,error:0}))
  const byName = new Map(stats.map(p=>[p.name,p]))
  for (const e of events) {
    if (e.cut) continue
    const actor = byName.get(e.player || e.voter || e.witch)
    if (!actor) continue
    if (['discussion','campaign','pk','last_words','vote_reason','wolf_chat'].includes(e.type)) actor.words += Array.from(e.message || '').length
    if (e.type === 'vote' && byName.has(e.target)) {
      const target = byName.get(e.target)
      if (actor !== target) target.heat++
      if (wolf(actor) !== wolf(target)) actor.score++
      else if (actor !== target) actor.error++
    }
    if (e.type === 'witch_decision' && e.saved) {
      const saved = byName.get(e.wolfTarget)
      if (saved && !wolf(saved)) actor.score += 2
    }
    const target = byName.get(e.killTarget || e.target)
    if (!target) continue
    if (e.type==='seer_action' && wolf(target)) actor.score+=2
    if (e.type==='hunter_shot' || e.type==='witch_decision') {
      if (wolf(actor)!==wolf(target)) actor.score+=3
      else actor.error+=3
    }
  }
  function leader(key,players=stats) {
    return players.filter(p=>p[key]>0).sort((a,b)=>b[key]-a[key])[0]
  }
  const winners = stats.filter(p=>(p.party || (wolf(p) ? 'werewolf' : 'villager'))===winner)
  const best = leader('score',winners) || leader('words',winners)
  const loud = leader('words'), suspected = leader('heat'), mistake = leader('error')
  return [
    ['MVP',best,best && (best.score > 0 ? best.score+' 分' : best.words+' 字')],
    ['最离谱操作',mistake,mistake && '误伤 '+mistake.error+' 分'],
    ['最话痨',loud,loud && loud.words+' 字'],
    ['被怀疑王',suspected,suspected && suspected.heat+' 票'],
  ]
}
