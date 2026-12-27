import { monologue, neutralNote } from '../../../games/werewolf/monologue.js'

const brands = [
  [/claude|anthropic|sonnet|opus|haiku/i,'CLAUDE',0,'#ff9268'],
  [/deepseek|深度求索/i,'DEEPSEEK',1,'#7abaff'],
  [/gemini|google/i,'GEMINI',2,'#c5a4ff'],
  [/kimi|moonshot/i,'KIMI',3,'#ff95df'],
  [/chat[ _-]?gpt|^gpt|^o[134]\b|openai/i,'GPT',4,'#56f8bd'],
  [/grok|xai/i,'GROK',5,'#ffcf67'],
  [/glm|智谱|zhipu/i,'GLM',6,'#7aebff'],
  [/doubao|豆包/i,'豆包',7,'#ff7f97'],
  [/qwen|通义/i,'QWEN',8,'#d8fa72'],
]

export function castMember(p, index) {
  const id = p.model?.split('/').at(-1) || ''
  const brand = brands.find(([re]) => re.test(id)) || brands.find(([re]) => re.test(p.name))
  const hash = Array.from(id || p.name).reduce((n,c) => (n*31+c.codePointAt(0)) >>> 0,0)
  const [,label,sprite,color] = brand || [null,Array.from(id || p.name).slice(0,8).join('').toUpperCase(),9+hash%7,'#b5ccda']
  const seat = index + 1
  return {...p,seat,label,color,style:{
    '--model':color, '--x':(sprite%4)*100/3+'%', '--y':Math.floor(sprite/4)*100/3+'%',
  }}
}

export const wolf = p => ['werewolf','wolf_king'].includes(p?.role)
export const faction = p => wolf(p) ? '狼' : p.role === 'villager' ? '民' : '神'

const actions = {
  wolf:'wolf_chat', guard:'guard_action', seer:'seer_action', witch:'witch_decision',
  badge:'mayor_successor', shoot:'hunter_shot',
}

// Keep raw event order for the inspector. A declaration may be revealed
// several decisions later, so match by player and phase, not just adjacency.
export function buildFrames(events) {
  const frames = []
  const pending = new Map()
  const placeholders = new Set()
  for (const event of events) {
    if (['witch_save','witch_kill'].includes(event.type)) continue
    if (event.type === 'thought') {
      const text = monologue(event.thought || event.message)
      if (event.source==='neutral' || text === neutralNote) placeholders.add(event.player)
      if (text && text !== neutralNote && event.source !== 'neutral') {
        pending.set(event.player,{text:Array.from(text).slice(0,50).join(''),kind:event.kind})
      }
      continue
    }
    const type = event.type
    let name = event.playerName || event.player || event.witch || event.from
    if (!name && type === 'seer_action') name = [...pending].find(([,v])=> !v.kind || v.kind==='seer')?.[0]
    if (type==='wolf_action' && !name) {
      name = [...pending].find(([,v])=>v.kind==='wolf')?.[0]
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
    const note = (match && item.text) || (raw !== neutralNote && raw) || ''
    const key = {night_start:'入夜',dawn:'天亮',explosion:'自爆',hunter_shot:event.target?'开枪':''}[type]
    if (key) {
      frames.push({...event, cut:key, privateNote:''})
      if (type === 'night_start' || (type === 'dawn' && !event.deaths?.length)) continue
    }
    frames.push({...event, playerName:event.playerName || (match ? name : undefined), privateNote:Array.from(note).slice(0,50).join('') || (placeholder ? neutralNote : '')})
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
      for (const d of e.deaths || []) dead.add(d.name)
    }
    if (e.type === 'runoff') tied=e.tied || []
    if (['no_elimination','elimination'].includes(e.type)) tied=[]
    if (e.type === 'elimination') dead.add(e.player)
    if (e.type === 'mayor_elected') mayor=e.player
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
    if (['discussion','campaign','pk','last_words'].includes(e.type)) actor.words += Array.from(e.message || '').length
    if (e.type === 'vote' && byName.has(e.target)) {
      const target = byName.get(e.target)
      target.heat += e.weight || 1
      if (wolf(actor) !== wolf(target)) actor.score++
      else if (actor !== target) actor.error++
    }
    if (e.type === 'witch_decision' && e.saved) actor.score += 2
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
    ['MVP',best,best && best.score+' 分'],
    ['最离谱操作',mistake,mistake && '误伤 '+mistake.error+' 分'],
    ['最话痨',loud,loud && loud.words+' 字'],
    ['被怀疑王',suspected,suspected && suspected.heat+' 票'],
  ]
}
