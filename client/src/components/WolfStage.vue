<script>
// The keyed router-view replaces the entire stage when navigating between games.
// Keep a notice only for the destination route, even if its replay loads later.
const coverNotices = new WeakMap()
</script>

<script setup>
import { inject, onBeforeUnmount } from 'vue'
import { routerKey } from 'vue-router'
import { computed, ref, watch, onUnmounted, onMounted, nextTick } from 'vue'
import { consistencyLabels, buildFrames, assignCast, faction, wolf, subtitles, situation, awards } from '../utils/wolfRecording'
import { exportCover } from '../utils/recordingCover'
import MonologueBubble from './MonologueBubble.vue'
import { zh } from '../utils/zh'

const props = defineProps({ events: Array, players: Array, live: Boolean, gameId:String, finished:Boolean })
const providerFailure = computed(() => {
  const visible = props.live ? props.events : frames.value.slice(0, cursor.value + 1)
  return visible?.find(event => event.type === 'provider_error')
})
const budgetNotice = computed(() => {
  const events = props.events || []
  const latest = props.live ? events.at(-1) : frames.value[cursor.value]
  if (latest?.type === 'game_end' && latest.reason === 'token_budget') return 'Token 预算已用完，本局已结束'
  const warning = props.live && events.find(e=>e.type==='budget_warning')
  return warning && latest?.type !== 'game_end' ? warning.message : ''
})
const cursor = ref(0)
// Both the replay link and the live stream start playback on entry.
const playing = ref(true)
const introSeconds = ref(3)
const speed = ref(1)
const clean = ref(false)
const technical = new Set(['game_paused','game_resumed','budget_warning','budget_exceeded','provider_error','error','model_pass'])
const allFrames = computed(() => buildFrames(props.events || [],props.players))
const frames = computed(() => clean.value ? allFrames.value.filter(e=>!technical.has(e.type)) : allFrames.value)
function setClean(enabled) {
  if (exporting.value) return
  const previous = allFrames.value.indexOf(current.value)
  clean.value = enabled
  const index = frames.value.indexOf(allFrames.value[previous])
  cursor.value = index >= 0 ? index : Math.max(0, allFrames.value.slice(0,previous).filter(e=>!technical.has(e.type)).length-1)
  if (index < 0) {
    page.value = 0
    resizedPosition = null
  }
}
const seats = computed(() => assignCast(frames.value[0]?.players || props.players || []))
const current = computed(() => frames.value[cursor.value] || {})
const actionRole = { seer_action: 'seer', witch_decision: 'witch' }
const speaker = computed(() => {
  const e = current.value
  const named = e.playerName || e.voter || e.player || e.witch || e.from || e.speaker
  if (e.type === 'wolf_action') return pack.value.length===1 ? pack.value[0].name : ''
  if (named) return named
  const role = actionRole[e.type]
  if (role) return seats.value.find(p => p.role === role)?.name
  return ''
})
const active = computed(() => seats.value.find(p => p.name === speaker.value))
const nightActor = computed(() => state.value.night && current.value.type==='wolf_action' && !active.value ? '狼队' : '')
const phases = {
  guard_action:'守卫行动', election_start:'上警', campaign:'竞选发言', pk:'平票对决',
  explosion:'狼人自爆', hunter_shot:'开枪结算', last_words:'遗言', muted:'禁言',
  game_start:'入席', mayor_candidacy:'竞选警长', mayor_vote:'警长投票', vote_reason:'投票理由', mayor_elected:'警长当选',
  mayor_successor:'警徽移交', wolf_chat:'狼队密谈', night_start:'入夜', wolf_action:'狼人行动',
  seer_action:'预言家查验', witch_decision:'女巫行动', dawn:'天亮', discussion:'自由讨论',
  vote:'放逐投票', elimination:'放逐结果', runoff:'平票加投', no_elimination:'无人出局',
  provider_error:'渠道连续错误', budget_exceeded:'预算耗尽', withdrawal:'退水确认', explosion_expired:'自爆计划失效', model_pass:'模型跳过', budget_warning:'预算提醒',
  game_end:'终局', thought:'心理分析', narrator:'主持播报', error:'异常', game_paused:'比赛暂停', game_resumed:'比赛继续'
}
const visible = computed(() => frames.value.slice(0, cursor.value+1))
const state = computed(() => situation(visible.value))
const pack = computed(() => seats.value.filter(p=>wolf(p) && !state.value.dead.has(p.name)))
const acting = p => current.value.type === 'wolf_action' ? pack.value.includes(p) : active.value===p
const line = computed(() => {
  const e = current.value
  switch (e.type) {
    case 'guard_action': return e.target ? '今晚守护 ' + e.target : '今晚空守。'
    case 'explosion':
    case 'last_words':
    case 'campaign':
    case 'pk':
    case 'muted':
    case 'hunter_shot': return e.message
    case 'narrator': return zh(e.message)
    case 'discussion': return e.message

    case 'wolf_chat': return e.message
    case 'night_start': return '天黑请闭眼。'
    case 'no_elimination': return '本轮无人被放逐。'
    case 'vote': return e.message || (e.target === '弃票' ? '我弃票' : '我投给 ' + (e.targetName || e.target)) + (e.weight === 1.5 ? '（警长 1.5 票）' : '')
    case 'vote_reason': return e.message
    case 'mayor_vote': return e.message || (e.pick === '弃票' ? '我弃票' : '我支持 ' + e.pick + ' 当警长')
    case 'mayor_candidacy': return (e.runs ? '我要竞选警长。' : '我放弃竞选。') + (e.reason || '')
    case 'mayor_elected': return e.player + ' 当选警长'
    case 'mayor_successor': return e.to ? e.from + ' 将警徽交给 ' + e.to : e.from + ' 撕毁了警徽'
    case 'wolf_action': return e.target ? '今晚袭击 ' + e.target : '今晚空刀。'
    case 'seer_action': return e.target + ' 的查验结果为' + (e.result === 'werewolf' ? '狼人' : '好人')
    case 'witch_decision': {
      const clue = e.wolfTarget ? (e.saved ? '救下 ' : '未救 ') + e.wolfTarget : e.known === false ? '解药已用，无法得知刀口' : '今晚无人被袭击'
      return clue + (e.killTarget ? '，毒杀 ' + e.killTarget : '。')
    }
    case 'dawn': return e.deaths?.length ? e.deaths.map(d => d.name).join('、') + ' 昨夜出局' : '昨夜是平安夜'
    case 'elimination': return e.player + ' 被放逐。'
    case 'runoff': return (e.tied || []).join('、') + ' 平票'
    case 'error': return e.message || '模型调用出错，请在完整记录中查看详情。'
    case 'provider_error': return e.message
    case 'game_end': return zh(e.winner) + ' · ' + zh(e.reason)
    case 'game_start': return seats.value.length + ' 位玩家已入座，身份已随机分配。首夜即将开始。'
    default: return zh(e.message || e.thought || phases[e.type] || '等待玩家入席')
  }
})
const note = computed(() => (current.value.privateNote || '').replace(/\s+/gu,' '))
const mind = computed(() => current.value.type === 'thought')
const dialogue = computed(() => mind.value ? '' : String(line.value || ''))
const shown = ref(0)
const page = ref(0)
const stage = ref(null)
const vertical = ref(false)
const pageSize = computed(() => vertical.value ? 32 : 56)
let resizedPosition = null
watch(pageSize, (_,oldSize) => {
  if (card.value) { page.value=0; resizedPosition=null; return }
  const previous = splitPages(dialogue.value,oldSize)
  const offset = previous.slice(0,page.value).reduce((n,p)=>n+p.text.length,0) + shown.value
  let start=0
  for (const [i,part] of pages.value.entries()) {
    if (offset<=start+part.text.length || i===pages.value.length-1) {
      if (i!==page.value || chunk.value.text !== previous[page.value]?.text) {
        resizedPosition=Math.max(0,Math.min(part.text.length,offset-start))
      }
      page.value=i
      break
    }
    start+=part.text.length
  }
})
const pages = computed(() => splitPages(dialogue.value,pageSize.value))
function splitPages(value,limit) {
  const chunks = []
  function add(text) {
    let part = ''
    for (const sentence of text.match(/[^。？！；!?\n]+[。？！；!?\n]*|[。？！；!?\n]+/gu) || []) {
      if (part && part.length + sentence.length > limit) {
        chunks.push({ text: part })
        part = ''
      }
      part += sentence
      while (part.length > limit) {
        const split = part.lastIndexOf('，', limit - 1) + 1
        const end = split > limit * .65 ? split : limit
        chunks.push({ text: part.slice(0, end) })
        part = part.slice(end)
      }
    }
    if (part) chunks.push({ text: part })
  }
  add(value.replace(/\s+/gu,' '))
  return chunks.length ? chunks : [{ text:'' }]
}
const chunk = computed(() => pages.value[Math.min(page.value,pages.value.length-1)])
const fullLength = computed(() => chunk.value.text.length)
const revealPlayer = computed(() => {
  const e = current.value
  if (e.type === 'explosion') return seats.value.find(p => p.name === e.player)
  if (e.type === 'hunter_shot' && e.target) return seats.value.find(p => p.name === e.target)
  if (e.type === 'elimination') return seats.value.find(p => p.name === e.player)
  if (e.type === 'dawn' && e.deaths?.length) return seats.value.find(p => p.name === e.deaths[0].name)
  return null
})
const balloting = computed(() => ['mayor_vote','vote','runoff','vote_reason'].includes(current.value.type))
const tallyType = computed(() => current.value.type === 'vote_reason' ? (current.value.election ? 'mayor_vote' : 'vote') : current.value.type)
const counts = computed(() => {
  const result = new Map()
  if (!balloting.value) return result
  for (let i = cursor.value; i >= 0; i--) {
    const e = frames.value[i]
    if (e.type === 'vote_reason') continue
    if (e.type !== tallyType.value) break
    const name = e.pick || e.targetName || e.target
    if (name && name !== '弃票') result.set(name, (result.get(name) || 0) + (e.weight || 1))
  }
  return result
})
const candidates = computed(() => current.value.tied || [...counts.value.keys()].sort((a,b) => counts.value.get(b) - counts.value.get(a)))
const mood = computed(() => {
  if (current.value.stance === 'attack' || /质疑|怀疑|说谎|矛盾/.test(dialogue.value)) return 'suspicious'
  if (current.value.stance === 'defense' || /紧张|冤枉|自证|危险/.test(dialogue.value)) return 'tense'
  return 'neutral'
})
const screen = ref(null)
const countdown = ref(0)
const exporting = ref(false)
const exportError = ref('')
const form = ref({})
const intro = computed(() => current.value.type === 'game_start')
const outro = computed(() => current.value.type === 'game_end')
const card = computed(() => intro.value || outro.value || mind.value || current.value.cut)
const cast = computed(() => new Map(seats.value.map(p=>[p.name,p])))
const alive = computed(() => seats.value.filter(p=>!state.value.dead.has(p.name)))
const groups = computed(() => ['狼','神','民'].map(label=>[label,alive.value.filter(p=>faction(p)===label).length]))
const stars = computed(() => outro.value ? awards(visible.value,seats.value,current.value.winner) : [])
const hero = computed(() => active.value || revealPlayer.value)
const words = computed(() => subtitles(chunk.value.text.slice(0,shown.value)))
const period = computed(() => '第 ' + (state.value.day || 1) + (state.value.night?' 夜':' 天'))
const phase = computed(() => phases[current.value.type] || '主持播报')
const winner = computed(() => ({villager:'好人阵营获胜',werewolf:'狼人阵营获胜',draw:'本局平局'})[current.value.winner] || '对局结束')
const shot = computed(() => current.value.type==='hunter_shot')
const cutTitle = computed(() => {
  if (current.value.type === 'dawn' && !current.value.deaths?.length) return '平安夜'
  return current.value.cut
})
const coverTitle = computed(() => {
  if (intro.value) return seats.value.length + ' 人局 · 狼人杀'
  if (outro.value) return winner.value
  if (current.value.cut) return cutTitle.value
  return period.value + ' · ' + (hero.value?.label || '') + ' ' + phase.value
})
const spoken = computed(() => ['discussion','campaign','mayor_candidacy','pk','last_words'].includes(current.value.type))
const glow = computed(() => {
  if (!state.value.night) return hero.value?.color || '#65ffd0'
  return ({seer:'#c48bff',witch:'#56ff95',guard:'#75ddff'})[active.value?.role] ||
    (wolf(active.value) || current.value.type==='wolf_action' ? '#ff4f69' : '#78caff')
})
const title = computed(() => intro.value ? '大模型狼人杀' : winner.value)
function seatNo(name) { return cast.value.get(name)?.seat || '—' }
function label(p) { return p.seat+'号·'+p.label }
const cardsAcross = computed(() => {
  const n = seats.value.length
  if (vertical.value) return n <= 9 ? 3 : 4
  return n <= 6 ? n : Math.ceil(n / 2)
})
const rating = player => form.value[player.model]
function delta(p) {
  const n = rating(p)?.delta
  return n == null ? '—' : (n>0?'+':'')+n
}

const router = inject(routerKey, null)
const recordingId = computed(() => props.gameId || props.events?.[0]?.gameId)
watch(recordingId, () => {
  clearInterval(clock)
  clearPlayback()
  clearError()
  reportPendingCoverError()
  countdown.value=0
  exporting.value=false
  following.value=false
  clean.value=false
  vertical.value=false
  playing.value=true
  speed.value=1
  cursor.value=0
  page.value=0
  shown.value=0
  resizedPosition=null
  form.value={}
}, {flush:'sync'})

watch([recordingId, () => props.finished, () => !!props.events?.length], async ([id,done,started],_,onCleanup)=>{
  if (!id || !started) return
  const request = new AbortController()
  onCleanup(()=>request.abort())
  try {
    const res = await fetch('/api/games/'+encodeURIComponent(id)+'/form',{signal:request.signal})
    if (res.ok) {
      const data = await res.json()
      if (!request.signal.aborted) form.value = data
    }
  } catch { /* Local static archives without rating history use a dash. */ }
}, {immediate:true})

let clock
function leaveRecording() {
  if (exporting.value) return
  clearInterval(clock)
  countdown.value=0
  setClean(false)
  reportPendingCoverError()
}
function enterClean() {
  if (exporting.value) return
  clearError()
  setClean(true)
  nextTick(()=>stage.value?.focus({preventScroll:true}))
}
function record(portrait) {
  if (exporting.value || countdown.value || !frames.value.length) return
  vertical.value=portrait
  speed.value=1
  seek(0)
  clearPlayback()
  remaining=frameDuration()
  enterClean()
  countdown.value=3
  clearInterval(clock)
  clock=setInterval(()=>{
    if (--countdown.value===0) {
      clearInterval(clock)
      playing.value=true
    }
  },1000)
}
let errorTimer
let pendingCoverError = null
function reportPendingCoverError() {
  if (!pendingCoverError) return
  showError(pendingCoverError.message)
  pendingCoverError = null
}
function clearPendingCoverError(id) {
  if (id===recordingId.value && pendingCoverError?.id===id) pendingCoverError = null
}
function showError(message) {
  clearError()
  exportError.value = message
  errorTimer = setTimeout(clearError, 3500)
}
let disposed=false
function clearError() {
  clearTimeout(errorTimer)
  exportError.value=''
}
async function cover() {
  if (!screen.value || countdown.value || exporting.value) return
  const id = recordingId.value
  clearPendingCoverError(id)
  const portrait = vertical.value
  const title = '狼人杀 · '+coverTitle.value
  clearError()
  // The playback watcher suspends both timers during capture, leaving the
  // user's play/pause selection intact, including when the PNG fails.
  exporting.value=true
  try {
    await nextTick()
    if (!disposed && id===recordingId.value) {
      await exportCover(screen.value,portrait,title)
      if (!disposed) clearPendingCoverError(id)
    }
  } catch (err) {
    if (!disposed && id===recordingId.value) {
      if (clean.value) {
        const time = new Date().toLocaleString('zh-CN', {hour12:false})
        pendingCoverError = {id, message:'对局 ' + (id || '未知') + ' · ' + time + ' 封面导出失败，请重试。'}
      } else {
        showError('封面导出失败，请重试。')
      }
    }
    console.error(err)
  } finally {
    if (!disposed && id===recordingId.value) {
      exporting.value=false
      if (following.value && playing.value) cursor.value=Math.max(0,frames.value.length-1)
    }
  }
}
function playbackKey(event) {
  if (event.code==='Space' && event.repeat && (clean.value || screen.value?.parentElement?.contains(event.target))) {
    event.preventDefault()
    return
  }
  if (!clean.value || event.altKey || event.ctrlKey || event.metaKey) return
  if (exporting.value) { event.preventDefault(); return }
  if (event.target.closest?.('button') && event.code!=='Space' && event.key!=='Escape') return
  if (event.key==='Escape') leaveRecording()
  else if (countdown.value) return
  else if (event.code==='Space') play()
  else if (event.code==='KeyP') cover()
  else if (event.key==='ArrowRight') step(1)
  else if (event.key==='ArrowLeft') step(-1)
  else return
  event.preventDefault()
}
onBeforeUnmount(()=>{
  const target = router?.currentRoute.value
  if (pendingCoverError && target?.name==='game' && target.params.id!==pendingCoverError.id) {
    coverNotices.set(target,pendingCoverError.message)
  }
})
onMounted(()=>{
  window.addEventListener('keydown',playbackKey)
  const target = router?.currentRoute.value
  if (target && target.params.id===recordingId.value && coverNotices.has(target)) {
    showError(coverNotices.get(target))
    coverNotices.delete(target)
  }
})
onUnmounted(()=>{
  disposed=true
  clearError()
  clearInterval(clock)
  window.removeEventListener('keydown',playbackKey)
})

const reduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
function position(i) {
  const angle = i*2*Math.PI/seats.value.length-Math.PI/2
  const y = Math.sin(angle)
  // Leave the central speech bubble clear of the nameplates at the top.
  const edge = y < -.6 && i !== 0 ? Math.min(50, 35.5 / -y) : 37
  return {
    ...seats.value[i].style,
    left: (50+39*Math.cos(angle))+'%',
    top: (49+edge*y)+'%',
    zIndex: 10+Math.round(8*Math.sin(angle)),
  }
}

let timer, reveal, remaining = 0, startedAt = 0, rate = 1
const following = ref(false)
function clearPlayback() {
  if (timer) remaining = Math.max(0, remaining - (performance.now() - startedAt) * rate)
  clearTimeout(timer)
  clearInterval(reveal)
  timer = null
}
function next() {
  timer = null
  if (!card.value && page.value + 1 < pages.value.length) page.value++
  else if (cursor.value + 1 < frames.value.length) seek(cursor.value + 1, playing.value)
  else if (!props.live || props.finished || current.value.type === 'game_end') playing.value = false
}
function frameDuration() {
  if (intro.value) return seats.value.length >= 12 ? 6000 : 3000
  if (mind.value) return current.value.duration
  if (current.value.cut) return 800
  return Math.max(balloting.value ? 950 : 1800, fullLength.value * 130)
}

// Only a new subtitle resets the typewriter. Playback controls change the
// remaining clock, so pausing or exporting never replays a line.
watch([recordingId, cursor, page, () => current.value.type, () => chunk.value.text, playing, speed, exporting],
  ([id,index,n,type,text], [oldId,oldIndex,oldPage,oldType,oldText]) => {
    clearPlayback()
    if (!type) return
    const changed = id!==oldId || index!==oldIndex || n!==oldPage || type!==oldType || text!==oldText
    if (changed) {
      remaining = frameDuration()
      shown.value = resizedPosition ?? (playing.value && !reduced && !card.value ? 0 : fullLength.value)
      resizedPosition = null
    }
    if (!playing.value || exporting.value || countdown.value) return
    if (outro.value) { playing.value=false; return }
    startedAt = performance.now()
    rate = speed.value
    if (intro.value) {
      const update = () => { introSeconds.value = Math.max(1,Math.ceil((remaining-(performance.now()-startedAt)*rate)/1000)) }
      update()
      reveal = setInterval(update,100)
    } else if (shown.value < fullLength.value) {
      reveal = setInterval(() => {
        shown.value = Math.min(shown.value+1,fullLength.value)
        if (shown.value >= fullLength.value) clearInterval(reveal)
      },42 / rate)
    }
    timer = setTimeout(next,remaining / rate)
  }, {immediate:true})

watch(() => frames.value.length, (length,oldLength) => {
  if (cursor.value >= length) seek(length-1, playing.value)
  if (!props.live || exporting.value || !playing.value || !oldLength || length<=oldLength) return
  if (following.value) {
    cursor.value = length-1
    page.value = 0
  } else if (!timer && length > cursor.value+1 && current.value.type) next()
})
watch(() => pages.value.length, size => { page.value = Math.min(page.value,size-1) })
onUnmounted(clearPlayback)

function seek(index, resume = false) {
  if (exporting.value) return
  following.value=false
  playing.value = resume
  cursor.value = Math.max(0, Math.min(index, frames.value.length - 1))
  page.value = 0
}
function scrub(index) {
  if (exporting.value) return
  const liveEdge = props.live && !props.finished && index===frames.value.length-1
  seek(index,liveEdge)
  following.value=liveEdge
}
function step(direction) {
  if (exporting.value) return
  following.value=false
  playing.value = false
  if (direction === 1) next()
  else if (page.value) page.value--
  else {
    seek(cursor.value - 1)
    if (!card.value) page.value = pages.value.length - 1
  }
}
function play() {
  if (exporting.value) return
  if (!playing.value && (!props.live || current.value.type === 'game_end') &&
      cursor.value === frames.value.length - 1 && (card.value || page.value === pages.value.length - 1)) seek(0)
  playing.value = !playing.value
  if (playing.value && following.value) cursor.value=frames.value.length-1
}
</script>

<template>
  <section ref="stage" class="forest" tabindex="-1" :class="{vertical,clean}">
    <header class="tools">
      <b>狼人杀</b>
      <button :disabled="exporting" @click="vertical=!vertical">{{ vertical ? '横屏预览' : '竖屏预览' }}</button>
      <button :disabled="exporting" @click="enterClean">净屏</button>
      <button :disabled="exporting || !frames.length" @click="cover">{{ exporting ? '正在生成…':'导出封面 PNG' }}</button>
      <button class="preset" :disabled="exporting || !frames.length" @click="record(true)">竖屏录制 9:16</button>
      <button class="preset" :disabled="exporting || !frames.length" @click="record(false)">横屏录制 16:9</button>
    </header>
    <div v-if="!clean" class="tips">录制从片头开始　·　空格 暂停 / 继续　← → 翻页　P 导出封面　Esc 或双击退出净屏</div>
    <div v-if="!clean && exportError" role="alert" class="notice">{{ exportError }}</div>
    <div v-if="!clean && (providerFailure || budgetNotice)" class="notice" role="alert">{{ providerFailure?.message || budgetNotice }}</div>
    <div ref="screen" class="screen" :class="{ night:state.night, printing:exporting }" :style="{'--glow':glow}" @dblclick="leaveRecording">
      <div class="safe">
        <div v-if="countdown" class="countdown" :key="countdown"><b>{{ countdown }}</b></div>
        <div v-else-if="intro || outro" class="card" :class="{outro}" :key="current.type">
          <div class="marquee">
            <div class="kicker">{{ intro ? 'NIGHTBYTE　 /　 开场阵容' : 'NIGHTBYTE　 /　 终局揭晓' }}<span v-if="intro && !clean && !exporting" class="intro-status">{{ playing ? introSeconds+' 秒后入夜' : '已暂停' }}</span></div>
            <h1>{{ title }}</h1>
            <div v-if="intro" class="byline">{{ seats.length }} 人盲抽　 ·　 狼人杀　 /　 赛前 Elo　 ·　 近 5 局</div>
            <div v-else class="byline">{{ ['werewolf','villager'].includes(current.winner) ? zh(current.reason) : '本局结束' }}　·　第 {{ current.round }} 轮　 /　 Elo 涨跌</div>
          </div>
          <div class="lineup" :style="{'--cols':cardsAcross}">
            <div v-for="p in seats" :key="p.name" class="member" :style="p.style">
              <div class="sprite bust"></div>
              <strong>{{ label(p) }}</strong>
              <template v-if="intro">
                <b>{{ rating(p)?.rating ?? '—' }}</b>
                <div class="form" :title="'最近五局，左旧右新'">
                  <i v-for="n in 5" :key="n" :class="{won:rating(p)?.form[n-1]===true,lost:rating(p)?.form[n-1]===false}"></i>
                </div>
              </template>
              <template v-else>
                <div class="result"><em :class="{bad:wolf(p)}">{{ zh(p.role) }}</em><b :class="{bad:rating(p)?.delta<0}">{{ delta(p) }}</b></div>
              </template>
            </div>
          </div>
          <div v-if="outro" class="awards">
            <div v-for="[name,p,metric] in stars" :key="name" :style="p?.style">
              <span>{{ name }}</span><b>{{ p ? label(p) : '暂无' }}</b><small>{{ metric }}</small>
            </div>
          </div>
          <div v-else class="form-key"><span>■ 胜</span>　<em>■ 负</em>　□ 暂无战绩</div>
        </div>
        <div v-else-if="current.cut" class="cut" :key="cursor" :class="{blast:current.type==='explosion',shot,peace:cutTitle==='平安夜'}">
          <small>第 {{ state.day }} 轮　 /　 狼人杀</small>
          <h1>{{ cutTitle }}</h1>
          <strong v-if="active">{{ label(active) }}</strong>
        </div>
        <template v-else>
          <div class="hud">
            <div class="tracker">
              <b>{{ period }}</b>
              <div class="survivors">
                <span v-for="p in seats" :key="p.name" :style="p.style" :class="{gone:state.dead.has(p.name),'pack-role':wolf(p),'power-role':faction(p)==='神'}"
                  :title="[label(p),zh(p.role),p.model].filter(Boolean).join(' · ')" :aria-label="label(p)+'，'+zh(p.role)+(state.dead.has(p.name)?'，已出局':'，存活')">
                  <i class="sprite bust"><small>{{ p.seat }}</small></i>
                  <em class="model-tag" :class="{versioned:p.label.length>8}">{{ p.label }}</em>
                  <strong>{{ zh(p.role) }}</strong>
                </span>
              </div>
              <div class="groups"><span v-for="[k,n] of groups" :key="k">{{ k }} <b>{{ n }}</b></span></div>
            </div>
            <div class="intel">
              <b>警徽 {{ state.mayor ? seatNo(state.mayor)+'号':'无' }}</b>
              <div class="potions"><span :class="{spent:!state.antidote}">解药{{ state.antidote?' ●':' ×' }}</span>　<span :class="{spent:!state.poison}">毒药{{ state.poison?' ●':' ×' }}</span></div>
              <div class="checks">查验 <span v-if="!state.checks.length">暂无</span><b v-for="(check,i) of state.checks" :key="i" :class="{red:check.wolf}">{{ seatNo(check.name) }}{{ check.wolf?'狼':'好' }}</b></div>
            </div>
          </div>
          <section v-if="mind" class="mind-card" :key="cursor" :style="hero?.style">
            <header>
              <div v-if="hero" class="sprite bust"></div>
              <div><b>心理分析</b><h2>{{ hero ? label(hero) : current.player }}</h2></div>
            </header>
            <p><span v-for="(part,i) in subtitles(current.thought)" :key="i" :style="{color:part.color}">{{ part.word }}</span></p>
          </section>
          <div v-else class="scene">
            <div class="room" :class="{packed:seats.length>9}">
              <div class="backdrop" aria-hidden="true"></div>
              <div v-for="(p,i) in seats" :key="p.name" class="actor" :style="position(i)"
                :class="{talking:acting(p), fallen:state.dead.has(p.name), dim:state.tied.length && !state.tied.includes(p.name), tied:state.tied.includes(p.name)}"
                :title="[p.name,zh(p.role),p.model].join(' · ')">
                <div class="sprite"></div>
                <b>{{ label(p) }}</b>
                <span v-if="counts.has(p.name)" class="chips">{{ counts.get(p.name) }} 票</span>
              </div>
              <div v-if="balloting" class="tally" :style="hero?.style">
                <MonologueBubble :note="note" />
                <strong>{{ phase }}</strong>
                <span v-for="name in candidates.slice(0,4)" :key="name">{{ seatNo(name) }} 号　{{ counts.get(name) || 0 }} 票</span>
              </div>
              <div v-else-if="hero" class="focus" :key="hero.name" :style="hero.style">
                <MonologueBubble :key="cursor" :note="note" />
                <div class="portrait" :class="mood">
                  <div class="sprite bust"></div>
                  <strong>{{ label(hero) }}</strong>
                </div>
                <div v-if="current.analysis" class="inference">
                  <b v-if="current.analysis.suspect">怀疑 → {{ current.analysis.suspect }}号</b>
                  <b class="trust" v-if="current.analysis.trust">信任 → {{ current.analysis.trust }}号</b>
                  <small v-if="current.analysis.plan">{{ current.analysis.plan }}</small>
                </div>
              </div>
              <div v-else class="seal">{{ phase }}</div>
            </div>
            <article :key="cursor" :style="hero?.style">
              <div class="phase"><i></i>{{ phase }}　 /　 全知视角</div>
              <h2>{{ hero ? label(hero) : nightActor || '主持人' }}<small v-if="hero">{{ zh(hero.role) }}</small></h2>
              <div class="caption" aria-live="polite">
                <h3>{{ current.type==='wolf_chat'?'狼队密谈':spoken?'公开发言':phase }}
                  <b v-if="current.consistency==='match' || current.consistency==='flip'" class="consistency" :class="current.consistency">{{ consistencyLabels[current.consistency] }}</b>
                  <small v-if="pages.length>1">{{ page+1 }} / {{ pages.length }}</small>
                </h3>
                <p><span v-for="(part,i) in words" :key="i" :class="{keyword:part.color}" :style="{color:part.color}">{{ part.word }}</span><i v-if="shown<fullLength">▍</i></p>
              </div>
            </article>
          </div>
        </template>
      </div>
      <div v-if="exporting && !intro && !outro" class="cover-title">{{ coverTitle }}</div>
    </div>
    <footer :inert="exporting">
      <button @click="step(-1)" :disabled="!cursor && !page">上一条</button>
      <button class="play" @click="play">{{ playing ? '暂停播放' : '播放' }}</button>
      <button @click="step(1)" :disabled="cursor+1 >= frames.length && page+1 >= pages.length">下一条</button>
      <input aria-label="观战进度" :disabled="exporting" type="range" :max="Math.max(0,frames.length-1)" :value="cursor" @input="scrub(+$event.target.value)" />
      <span>{{ frames.length ? cursor+1 : 0 }} / {{ frames.length }}</span>
      <select v-model.number="speed" aria-label="播放速度"><option v-for="n in [0.5,1,1.5,2,4]" :value="n">{{ n }} 倍</option></select>
    </footer>
    <div v-if="clean" class="touch-controls" aria-label="录制控制">
      <button v-if="!countdown" :disabled="exporting" @click.stop="play">{{ playing ? '暂停' : '继续' }}</button>
      <button :disabled="exporting" @click.stop="leaveRecording">退出</button>
    </div>
  </section>
</template>

<style scoped>
.forest {
  --mint:#70f9cf;
  color:#effcfb; background:#051217;
  margin:10px auto 25px; border:1px solid #254448;
  font-family:"Microsoft YaHei","PingFang SC",sans-serif;
  outline:none; isolation:isolate;
}
.forest * { box-sizing:border-box; }
.tools,footer,.tips {
  display:flex; align-items:center; gap:9px; flex-wrap:wrap;
  padding:10px 14px; color:#a5c7c8; font-size:13px;
}
.tools b { color:var(--mint); font-size:19px; letter-spacing:3px; margin-right:auto }
.tips { color:#8ba3ac; padding-top:0; font-size:12px }
.tools button,footer button,footer select {
  background:#0d1e25;border:1px solid #335457;font:inherit;
  padding:7px 11px;cursor:pointer;color:#e5fffb;white-space:nowrap;
}
.tools button.preset { color:var(--mint); border-color:#357c6d }
.forest button:hover:not(:disabled),footer .play {background:var(--mint);color:#021513}
.forest button:disabled {opacity:.45;cursor:default}
footer input {flex:1;min-width:95px;accent-color:var(--mint)}
.notice { background:#241612; color:#ffbf97; padding:8px 16px; overflow-wrap:anywhere }
.screen {
  aspect-ratio:16/9;
  width:100%; margin:auto; position:relative; overflow:hidden;
  isolation:isolate; container-type:inline-size;
  background:linear-gradient(#03101988,#031019aa),url('../assets/sky.png') center/cover;
  --signal:#74f9d3;
}
.vertical .screen {width:min(100%,500px); aspect-ratio:9/16}
.forest.clean {position:fixed; inset:0; z-index:9999; background:#000; display:grid; place-items:center; border:none; margin:0}
.forest.clean .screen {width:min(100vw,177.777778dvh);max-width:none}
.forest.clean.vertical .screen {width:min(100vw,56.25dvh)}
.clean :is(.tools,footer,.tips){display:none}
.clean .notice {position:absolute;z-index:300;max-width:80%;top:1%;font-size:12px}
.safe {position:absolute; inset:6% 3% 5%;display:flex;flex-direction:column;min-height:0}
/* Keep the same center and crop in preview, recording and exported frames. */
.vertical .safe {inset:11% 18% 25% 4%}
.sprite {background:url('../assets/actors.png') var(--x) var(--y)/400% 400% no-repeat;image-rendering:pixelated;aspect-ratio:1}
.sprite.bust {background-image:url('../assets/busts.png')}
.hud {flex:none;background:#06161bf7;border:1px solid #26585b;box-shadow:0 .35cqw #010607;margin-bottom:1cqw;font-size:1.22cqw}
.tracker,.intel,.survivors,.groups,.potions,.checks {display:flex;align-items:center}
.tracker,.intel {justify-content:space-between;gap:1cqw;padding:.37cqw 1.3cqw;white-space:nowrap}
.tracker>b {color:var(--mint);letter-spacing:.09em;font-size:1.5cqw}
.survivors {gap:.65cqw}
.survivors span {position:relative;width:4.45cqw;background:#15262e;border-bottom:.19cqw solid var(--model)}
.survivors i {display:block;width:100%;position:relative;font-style:normal}
.survivors strong {display:block;letter-spacing:0;line-height:1.45;font-size:1.06cqw;text-align:center;white-space:nowrap;color:#a4e7ff;background:#08191f}
.survivors .pack-role strong {color:#ff909a}
.survivors .power-role strong {color:#d9b6ff}
.survivors small {position:absolute;left:-.2cqw;bottom:0;color:white;background:#02121bd9;font:bold 1cqw monospace;padding:0 .17cqw}
.survivors .gone i {filter:grayscale(1) brightness(.46)}
.survivors .gone strong {color:#b4c6cc}
.survivors .gone {border-color:#4c616b}
.gone i:after {content:'';position:absolute;top:45%;left:-5%;width:110%;height:2px;background:white;transform:rotate(-45deg)}
.groups {gap:1cqw}
.groups span:first-child,.red {color:#ff909a!important}
.groups span:nth-child(2){color:#d1acff}
.groups span:last-child {color:#93e0fa}
.groups b {font:800 1.7cqw monospace}
.intel {border-top:1px solid #173840;color:#b7d0d4;font-size:1.1cqw;line-height:1.45}
.intel>b {color:#ffd686}
.potions {color:#80ffd3}
.potions span+span {color:#dca2ff}
.potions .spent {color:#7c949c;text-decoration:line-through}
.checks {gap:.7cqw;flex-wrap:wrap;justify-content:flex-end}
.checks b {color:var(--mint)}
.scene {display:grid;grid-template-columns:56fr 40fr;gap:1.2cqw;min-height:0;flex:1}
.room {position:relative;min-width:0;min-height:0;isolation:isolate;border:1px solid #316164;overflow:hidden;container-type:inline-size}
.backdrop {position:absolute;content:'';inset:0;background:linear-gradient(#00111c11,#02121d3d),url('../assets/inn.png') center/cover;image-rendering:pixelated;z-index:-2}
.night .backdrop {background-image:linear-gradient(#040d27aa,#05071a9c),url('../assets/den.png')}
.room:after {content:'';position:absolute;inset:12% 11%;z-index:-1;border-radius:50%;border:1px solid #8effe387;background:radial-gradient(ellipse,#082929b0,#082025cc);box-shadow:0 0 0 .6cqw #031c2199,inset 0 0 3cqw #0009}
.night .room:after {border-color:#6d83bf55;background:#020418a6}
.actor {position:absolute;transform:translate(-50%,-50%);width:13%;text-align:center}
.actor .sprite {width:100%;filter:drop-shadow(0 .4cqw .5cqw #000)}
.actor b {display:block;width:max-content;position:relative;left:50%;transform:translateX(-50%);color:var(--model);background:#041014f7;border:1px solid var(--model);font-size:1.95cqw;line-height:1.45;white-space:nowrap;margin-top:-3%;padding:0 .48cqw;box-shadow:0 .32cqw #05090d}
.actor:nth-child(n+10) b {font-size:1.83cqw}
.night .actor:not(.talking) .sprite {filter:brightness(.35) saturate(.5)}
.night .actor:not(.talking) b {color:#c0cbd4;border-color:#475a6c}
.actor.talking .sprite {filter:drop-shadow(0 0 1.5cqw var(--glow)) brightness(1.24);animation:float 1s alternate infinite steps(4)}
.actor.talking b {color:#030c12;background:var(--model);font-weight:900}
.actor.fallen .sprite {filter:grayscale(1) brightness(.4)!important}
.fallen b {text-decoration:line-through;color:#8897a1;border-color:#435059}
.actor.dim .sprite {opacity:.45}
.tied b {border-color:#ff5065}
.chips {position:absolute;right:-6%;top:5%;font:800 2.3cqw/1.4 monospace;background:#ffce6d;color:#241304;padding:0 .5cqw}
.focus,.seal,.tally {position:absolute;top:49%;left:50%;transform:translate(-50%,-50%);z-index:36;width:41%;text-align:center}
.focus {display:flex;flex-direction:column;align-items:center;gap:1.65cqw}
.portrait {width:61%;padding:.7cqw;background:#05151f;border:2px solid var(--model);box-shadow:0 0 0 .5cqw #030910,0 0 4cqw color-mix(in srgb,var(--glow) 62%,transparent);animation:pop .22s steps(5)}
.bubble + .portrait {width:46%}
.packed .actor {width:10.5%}
.packed .actor b {font-size:1.8cqw}
.packed .bubble + .portrait {width:44%}
.focus:has(.bubble){top:51%}
.portrait .sprite {width:100%;background-color:#112939;background-image:url('../assets/busts.png'),radial-gradient(ellipse at bottom,color-mix(in srgb,var(--model) 45%,#0b1822),#071323);background-size:400% 400%,100% 100%;background-position:var(--x) var(--y),center}
.portrait.suspicious .sprite {background-image:url('../assets/doubt.png')}
.portrait.tense .sprite {background-image:url('../assets/panic.png')}
.bubble + .portrait strong {font-size:1.96cqw;letter-spacing:-.04em;text-align:center}
.portrait strong {display:block;background:var(--model);color:#021217;font-size:2.5cqw;line-height:1.5;padding:.2cqw;white-space:nowrap}

.seal,.tally {text-shadow:0 .3cqw #011;font-weight:800;color:#bcfff3;font-size:4.1cqw}
.tally {display:grid;font-size:3.1cqw;gap:.8cqw}
.tally > span{color:#fff}
article {--model:#7aeacc;background:linear-gradient(145deg,#10272cfa,#040d16fa 85%);border:1px solid #30505a;position:relative;min-width:0;padding:3cqw 2.3cqw 1cqw;box-shadow:inset 0 .28cqw var(--model);animation:enter .18s steps(4)}
.phase,h3 {color:var(--model);font-size:1.28cqw;letter-spacing:.09em}
.phase i {display:inline-block;width:.58em;height:.58em;margin-right:.7em;background:var(--model);box-shadow:0 0 .7em var(--model)}
article h2 {color:#f5ffff;display:flex;align-items:center;gap:1cqw;font:bold 2.85cqw/1.25 var(--font,sans-serif);margin:1.15cqw 0 2.1cqw}
article h2 small {background:color-mix(in srgb,var(--model) 12%,transparent);color:var(--model);font-size:1.28cqw;padding:.3cqw .65cqw;white-space:nowrap}
.caption {border-top:1px solid #376164;padding-top:1.45cqw}
.caption h3 {margin:0 0 .65cqw;display:flex;justify-content:space-between}
.caption p {margin:0;font-size:2.08cqw;color:#f5f9ff;line-height:1.64;font-weight:600;overflow-wrap:anywhere;white-space:pre-wrap}
.caption i {color:var(--model)}
.keyword {font-size:1.16em;font-weight:900;line-height:1;text-shadow:0 0 .42em color-mix(in srgb,currentColor 33%,transparent)}
.vertical .hud {margin-bottom:1.7cqw}
.vertical .tracker,.vertical .intel {padding:.9cqw 1.4cqw;font-size:2.4cqw;gap:1cqw}
.vertical .tracker {display:grid;grid-template-columns:1fr auto;gap:.55cqw}
.vertical .survivors {grid-column:1/-1;grid-row:2;justify-content:center;gap:.58cqw}
.vertical .survivors span {width:7cqw}
.vertical .survivors:has(span:nth-child(11)) span {width:calc(100% / 12 - .55cqw)}
.vertical .survivors strong {font-size:1.9cqw}
.vertical .survivors:has(span:nth-child(11)) strong {font-size:1.63cqw}
.vertical .survivors small {font-size:2.1cqw}
.vertical .tracker .groups {justify-self:end}
.vertical .groups {gap:.65cqw;font-size:2.2cqw}
.vertical .groups b,.vertical .tracker>b {font-size:2.65cqw}
.vertical .checks {gap:.7cqw;max-width:43%;white-space:normal}
.vertical .scene {grid-template-columns:minmax(0,1fr);grid-template-rows:62cqw minmax(0,1fr);gap:1.5cqw}
.vertical article {padding:1.6cqw 2.6cqw;animation-name:fadeIn}
.vertical article h2 {font-size:4cqw;margin:.65cqw 0 1cqw;max-width:65%}
.vertical .phase,.vertical article h2 small,.vertical h3 {font-size:2.45cqw}
.vertical .caption {padding-top:1.35cqw}

.vertical .phase {display:none}
.vertical .caption h3 {position:absolute;right:2.6cqw;top:2.25cqw;line-height:5cqw;gap:1cqw;margin:0}
.vertical .room {--note-size:2.3cqw}
.vertical .room .actor b {padding-inline:.25cqw}
.card,.cut,.countdown {flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:0;position:relative}
.card {gap:1.45cqw}
.marquee {text-align:center;color:var(--signal);flex:none;text-shadow:0 .3cqw .5cqw #030816}
.kicker,.cut small {font:700 1.03cqw/1.3 monospace;letter-spacing:.36em}
.intro-status {margin-left:1.25em;letter-spacing:.04em;color:#fff4c6}
.marquee h1,.cut h1,.countdown b {font-size:4.6cqw;letter-spacing:.1em;line-height:1.14;margin:.35cqw 0;color:#fff8d2;text-shadow:0 .28cqw #8e5530,0 .5cqw #031019;font-weight:1000}
.byline,.form-key {font-size:1.16cqw;color:#d4e7e7;letter-spacing:.11em}
.form-key {font-size:1cqw;letter-spacing:0}
.form-key span,.result b {color:var(--mint)}
.form-key em,.bad {color:#ff8387!important;font-style:normal}
.lineup {display:grid;width:94%;grid-template-columns:repeat(var(--cols),1fr);gap:1cqw;place-content:center;justify-content:center;min-height:0}
.member {position:relative;display:flex;flex-direction:column;align-items:center;padding:.55cqw;background:linear-gradient(160deg,color-mix(in srgb,var(--model) 19%,#031716),#06121a 70%);border:1px solid color-mix(in srgb,var(--model) 65%,#062021);box-shadow:0 .32cqw #010812;overflow:hidden;min-width:0}
.member .sprite {height:9.1cqw;flex:none}
.member strong {color:var(--model);font-size:1.48cqw;line-height:1.45;white-space:nowrap}
.member>b,.result {font:bold 1.27cqw/1.35 monospace}
.form {display:flex;gap:.42cqw;margin:.35cqw 0 .1cqw}
.form i {width:1.12cqw;height:.37cqw;background:#2b454f}
.form .won {background:var(--mint)}
.form .lost {background:#ff7377}
.result {display:flex;justify-content:center;gap:.62cqw;align-items:center}
.result em {color:#c2e3ee;font-style:normal}
.outro .sprite {height:7.5cqw}
.awards {display:grid;grid-template-columns:repeat(4,1fr);gap:.9cqw;width:94%}
.awards div {display:grid;gap:.18cqw;padding:.65cqw 1.15cqw;background:#04141aeb;border-left:.25cqw solid var(--model,#58727e);position:relative}
.awards span {color:#ffda90;font-size:1.18cqw}
.awards b {font-size:1.55cqw;color:var(--model)}
.awards small {position:absolute;top:.73cqw;right:.75cqw;font-size:1.04cqw;color:#cadfef}
.vertical .card {gap:2cqw}
.vertical .card:not(.outro) {display:flex}
.vertical .card:not(.outro) .marquee,.vertical .form-key {align-self:center}
.vertical .marquee h1 {font-size:7.25cqw;margin:1cqw 0}
.vertical .lineup {width:100%;gap:1.4cqw}
.vertical .member {padding:1.1cqw .35cqw}
.vertical .member .sprite {height:14cqw}
.vertical .member strong {font-size:2.65cqw}
.vertical .member>b,.vertical .result {font-size:2.43cqw}
.vertical .form {gap:.65cqw;margin:.75cqw 0}
.vertical .form i {width:2.25cqw;height:.85cqw}
.vertical .kicker,.vertical .byline,.vertical .form-key {font-size:2.5cqw}
.vertical .outro .sprite {height:11cqw}
.vertical .outro .member {padding:.5cqw 0}
.vertical .awards {grid-template-columns:1fr 1fr;gap:1.6cqw;width:100%}
.vertical .awards div {padding:1.3cqw 2cqw;border-left-width:.6cqw}
.vertical .awards b {font-size:3.1cqw}
.vertical .awards span {font-size:2.65cqw}
.vertical .awards small {font-size:2.35cqw;top:1.4cqw;right:1.3cqw}
.screen:has(.card,.cut,.countdown) {background-image:linear-gradient(#0618223b,#02101a97 54%,#020c19ed),url('../assets/sky.png')}
.screen:has(.cut) {background-image:radial-gradient(ellipse,#03213585,#020f24fa),url('../assets/sky.png')}
.cut,.countdown {color:#92ffe3;text-align:center;animation:flash .28s steps(5)}
.cut small {font-size:1.8cqw;margin-bottom:1.3cqw}
.cut h1,.countdown b {font-size:14cqw;letter-spacing:.08em;text-shadow:0 .45cqw #035752,0 0 3cqw #28f6d66b;animation:slam .24s steps(5)}
.cut strong {margin-top:2.2cqw;font-size:2.8cqw;color:white;letter-spacing:.2em}
.blast,.shot {color:#ff7576}
.blast h1,.shot h1 {color:#fff1dc;text-shadow:0 .5cqw #9b2036,0 0 4cqw red}
.screen:has(.blast){animation:quake .45s steps(2),redflash .38s steps(5);background-image:radial-gradient(#77162290,#230310e6),url('../assets/den.png')}
.screen:has(.shot){background-image:linear-gradient(125deg,#06091acc 48%,#ffcf7d 49%,#58221c 50%,#0c0d16e6 51%),url('../assets/den.png')}
.screen:has(.peace) {background-image:radial-gradient(#156c4fc9,#011e1cdb),url('../assets/sky.png')}
.peace h1 {color:#aeffdb;text-shadow:0 0 4cqw #52ffae,0 .5cqw #1b8062}
.vertical .cut h1,.vertical .countdown b {font-size:21cqw}
.vertical .cut small,.vertical .cut strong {font-size:4.5cqw}
.cover-title {position:absolute;left:5%;top:1%;color:#fff6c8;font-size:2.05cqw;line-height:1.2;letter-spacing:.08em;font-weight:1000;text-shadow:0 2px #041423}
.vertical .cover-title {top:11.5%;left:4%;right:18%;text-align:center;font-size:3.4cqw;line-height:1.2;white-space:nowrap;background:#04141fee;padding:.45cqw;z-index:90}
.printing * {animation:none!important;transition:none!important}
@keyframes float {to{transform:translateY(-.75cqw)}}
@keyframes pop {from{opacity:.4;transform:scale(.91)}}
@keyframes fadeIn {from{opacity:.5}}
@keyframes enter {from{opacity:.5;transform:translateX(.65cqw)}}
@keyframes flash {from{opacity:.3}}
@keyframes slam {from{transform:scale(1.45)}}
@keyframes redflash {from{box-shadow:inset 0 0 23cqw #ff2145}}
@keyframes quake {20%,60%{transform:translate(.4%,.5%)}40%,80%{transform:translate(-.5%,-.3%)}}
@media(prefers-reduced-motion:reduce){.forest *{animation:none!important}}
@media(max-width:720px){
 .tools,footer{gap:6px;padding:8px}
 .tools button,footer button,footer select{font-size:12px;padding:6px}
 footer input{order:6;flex-basis:100%}
 .tips{font-size:11px;line-height:1.5}
}
.checks:has(b:nth-of-type(7)){font-size:.9cqw;column-gap:.35cqw}
.vertical .checks:has(b:nth-of-type(7)){font-size:1.94cqw}
.survivors .model-tag {display:block;white-space:nowrap;font:800 .78cqw/1.5 monospace;letter-spacing:-.04em;text-align:center;color:var(--model);background:#061319}
.survivors .gone .model-tag {color:#adc0c4}
.vertical .survivors .model-tag {font-size:1.37cqw}
.vertical .survivors:has(span:nth-child(11)) .model-tag {font-size:1.12cqw}
.vertical :is(.tracker,.intel) {padding-block:.55cqw}
.vertical .caption p {font-size:3.5cqw;line-height:1.34;word-break:break-all}
/* Reserve the title strip before capture so exporting never moves the HUD. */
.vertical .safe:has(.scene,.mind-card) {padding-top:6.5cqw}
.vertical .card:has(.member:nth-child(10)) .member strong {font-size:2.18cqw;letter-spacing:-.025em}
.vertical .intel .checks {overflow-wrap:anywhere}
.survivors .model-tag.versioned {font-size:.69cqw;line-height:1.7}
.vertical .survivors .model-tag.versioned {font-size:1.08cqw;line-height:1.9}
.vertical .survivors:has(span:nth-child(11)) .model-tag.versioned {font-size:.95cqw;line-height:1.77}
.vertical .tracker .survivors .model-tag {text-overflow:ellipsis;overflow:hidden}
.tally:has(.bubble) {top:50%;font-size:2.45cqw;gap:.25cqw}
.tally .bubble {margin-bottom:1.8cqw;text-shadow:none}
.touch-controls {display:none}
@media (any-pointer:coarse) {
  .touch-controls {display:flex;gap:10px;position:absolute;bottom:3%;z-index:1000}
  .touch-controls button {background:#05171dee;border:1px solid var(--mint);color:var(--mint);font-size:15px;min-width:64px;min-height:44px}
}
.mind-card {
  flex:1; min-height:0; display:grid; grid-template-columns:25% minmax(0,1fr);
  align-items:center; gap:3cqw; padding:2cqw 4cqw; color:#f0fcff;
  background:linear-gradient(115deg,color-mix(in srgb,var(--model) 15%,#081821),#06121afa 55%);
  border:1px solid var(--model); box-shadow:inset 0 0 0 .5cqw #071014;
}
.mind-card header {display:flex;flex-direction:column;gap:1cqw;text-align:center}
.mind-card .sprite {width:100%;background-color:#08121c;border-bottom:.35cqw solid var(--model)}
.mind-card b {font-size:1.5cqw;letter-spacing:.16em;color:var(--model)}
.mind-card h2 {font-size:2.05cqw;margin:.4em 0 0}
.mind-card p {margin:0;white-space:normal;font-size:2.47cqw;line-height:1.56;overflow-wrap:anywhere}
.vertical .mind-card {grid-template-columns:1fr;align-content:center;padding:3cqw}
.vertical .mind-card header {flex-direction:row;align-items:center;text-align:left;gap:3cqw}
.vertical .mind-card .sprite {width:14cqw}
.vertical .mind-card b {font-size:3cqw}
.vertical .mind-card h2 {font-size:4.3cqw}
.vertical .mind-card p {font-size:4.25cqw;line-height:1.42}
.focus:has(.inference) .portrait {width:44%}
.inference {background:#04141ef5;border:1px solid #387480;width:100%;padding:.85cqw;font-size:2.45cqw;line-height:1.35}
.inference b {color:#ff978f;white-space:nowrap}
.inference b+b {margin-left:1em}
.inference b.trust {color:#68ffcd}
.inference small {display:block;margin-top:.4cqw;font-size:2.25cqw;overflow-wrap:anywhere;color:#e4f6ff}
.consistency {background:#63f6c7;color:#031d1b;padding:0 .4em;font-size:.9em}
.consistency.flip {background:#ffb174}
</style>
