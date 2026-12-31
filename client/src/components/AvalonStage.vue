<script>
// The keyed router-view replaces the entire stage when navigating between games.
// Keep a notice only for the destination route, even if its replay loads later.
const coverNotices = new WeakMap()
</script>

<script setup>
import { inject, onBeforeUnmount } from 'vue'
import { routerKey } from 'vue-router'
import { computed, ref, watch, onUnmounted, onMounted, nextTick } from 'vue'
import { buildFrames, assignCast, subtitles, phases, situation, awards, endings } from '../utils/avalonRecording'
import { roleNames, questSizes, failsRequired, lineup, party } from '../../../games/avalon/roles'
import { exportCover } from '../utils/recordingCover'
import MonologueBubble from './MonologueBubble.vue'


const props = defineProps({ events:Array, live:Boolean, gameId:String, finished:Boolean })
const providerFailure = computed(() => {
  const visible = props.live ? props.events : frames.value.slice(0, cursor.value + 1)
  return visible?.find(event => event.type === 'provider_error')
})
const fallbackWarning = computed(()=>props.live && !props.finished &&
  props.events?.findLast(e=>e.type==='fallback_warning')?.message)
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
const allFrames = computed(() => buildFrames(props.events || []))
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
const current = computed(() => frames.value[cursor.value] || {})
const visible = computed(()=>frames.value.slice(0,cursor.value+1))
const state = computed(()=>situation(visible.value))
const intro = computed(()=>current.value.type==='game_start')
const outro = computed(()=>current.value.type==='game_end')
const card = computed(()=>intro.value || outro.value)
const seats = computed(()=>assignCast((outro.value ? current.value.players : frames.value[0]?.players) || []))
const roster = computed(()=>new Map(seats.value.map(p=>[p.name,p])))
const hero = computed(()=>roster.value.get(current.value.player))
const actor = p=>p.name===current.value.player
const crew = computed(()=>new Set(state.value.team || []))
const sizes = computed(()=>seats.value.length ? questSizes(seats.value.length) : [])
const ballot = computed(()=>new Map(current.value.votes?.map(v=>[v.player,v.approve])))
const goodCount = computed(()=>seats.value.length ? lineup(seats.value.length).filter(role=>party(role)==='good').length : 0)
const phase = computed(()=>phases[current.value.type] || '圆桌议事')
const winner = computed(()=>({good:'善良阵营获胜',evil:'邪恶阵营获胜',draw:'本局平局'})[current.value.winner] || '对局结束')
const stars = computed(()=>outro.value ? awards(visible.value,seats.value,current.value.winner) : [])
const title = computed(()=>intro.value?'阿瓦隆':winner.value)
const period = computed(()=>'任务 '+state.value.round+' / 5')
const note = computed(()=>current.value.thought || '')
const colour = computed(()=>hero.value?.style['--model'] || (current.value.success===false?'#ff7878':'#ffda85'))
const coverTitle = computed(()=>intro.value?'圆桌阵容':outro.value?winner.value:period.value+' · '+(hero.value?.label || '')+' '+phase.value)
const dialogue = computed(()=>current.value.message || '等待玩家入座…')
function label(p) { return p.seat+'号·'+p.label }
function seatNo(name) { return roster.value.get(name)?.seat || '—' }
const columns = computed(()=>vertical.value ? (seats.value.length===10?5:3) : seats.value.length<=6?seats.value.length:Math.ceil(seats.value.length/2))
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
const screen = ref(null)
const countdown = ref(0)
const exporting = ref(false)
const exportError = ref('')
const words = computed(() => subtitles(chunk.value.text.slice(0,shown.value)))
const router = inject(routerKey, null)
const recordingId = computed(() => props.gameId || props.events?.[0]?.gameId)
const form = ref({})
const rating = p => form.value[p.model]
watch([recordingId, () => !!props.events?.length], async ([id,started],_,onCleanup)=>{
  form.value={}
  if (!id || !started) return
  const request=new AbortController()
  onCleanup(()=>request.abort())
  try {
    const res=await fetch('/api/games/'+encodeURIComponent(id)+'/form',{signal:request.signal})
    if (!res.ok) return
    const data=await res.json()
    if (!request.signal.aborted) form.value=data
  } catch { /* A local archive without Elo data displays a dash. */ }
}, {immediate:true})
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
}, {flush:'sync'})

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
  const title = '阿瓦隆 · '+coverTitle.value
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
  if (intro.value) return seats.value.length === 10 ? 4500 : 3000
  if (current.value.type==='quest_result' || current.value.type==='assassination') return Math.max(3500,fullLength.value*120)
  return Math.max(current.value.type==='team_vote' ? 950 : 1800, fullLength.value * 130)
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
      <b>阿瓦隆</b>
      <button :disabled="exporting" @click="vertical=!vertical">{{ vertical ? '横屏预览' : '竖屏预览' }}</button>
      <button :disabled="exporting" @click="enterClean">净屏</button>
      <button :disabled="exporting || !frames.length" @click="cover">{{ exporting ? '正在生成…':'导出封面 PNG' }}</button>
      <button class="preset" :disabled="exporting || !frames.length" @click="record(true)">竖屏录制 9:16</button>
      <button class="preset" :disabled="exporting || !frames.length" @click="record(false)">横屏录制 16:9</button>
    </header>
    <div v-if="!clean" class="tips">录制从片头开始　·　空格 暂停 / 继续　← → 翻页　P 导出封面　Esc 或双击退出净屏</div>
    <div v-if="!clean && exportError" role="alert" class="notice">{{ exportError }}</div>
    <div v-if="!clean && (providerFailure || budgetNotice)" class="notice" role="alert">{{ providerFailure?.message || budgetNotice }}</div>
    <div v-if="!clean && fallbackWarning" class="notice" role="alert">{{ fallbackWarning }}</div>
    <div ref="screen" class="screen" :class="{printing:exporting}" :style="{'--glow':colour}" @dblclick="leaveRecording">
      <div class="safe">
        <div v-if="countdown" class="countdown" :key="countdown"><b>{{ countdown }}</b></div>
        <div v-else-if="intro || outro" class="card" :class="{outro}" :key="current.type">
          <div class="marquee">
            <div class="kicker">NIGHTBYTE　/　{{ intro ? '圆桌集结' : '终局揭晓' }}<span v-if="intro && !clean && !exporting" class="intro-status">{{ playing ? introSeconds+' 秒后提队' : '已暂停' }}</span></div>
            <h1>{{ title }}</h1>
            <div class="byline">{{ intro ? seats.length+' 人盲抽　 ·　 善良 '+goodCount+'　 /　 邪恶 '+(seats.length-goodCount) : endings[current.reason] || '本局结束' }}</div>
          </div>
          <div class="lineup" :style="{'--cols':columns}">
            <div v-for="p in seats" :key="p.name" class="member" :style="p.style" :title="p.model">
              <div class="sprite bust"></div>
              <strong :class="{long:label(p).length>10}">{{ label(p) }}</strong>
              <template v-if="intro">
                <b>{{ rating(p)?.rating ?? '—' }}</b>
                <div class="recent" title="最近五局，左旧右新">
                  <i v-for="n in 5" :key="n" :class="{won:rating(p)?.form[n-1]===true,lost:rating(p)?.form[n-1]===false}"></i>
                </div>
                <span v-if="p.seat===state.ladyHolder" class="lake">湖</span>
              </template>
              <b v-else :class="{bad:p.party==='evil'}">{{ roleNames[p.role] || '未揭晓' }}</b>
            </div>
          </div>
          <div v-if="outro" class="awards">
            <div v-for="[name,p,metric] in stars" :key="name" :style="p?.style">
              <span>{{ name }}</span><b>{{ p ? label(p) : '暂无' }}</b><small>{{ metric }}</small>
            </div>
          </div>
          <div v-else class="form-key">赛前 Elo　·　近 5 局　<span>■ 胜</span>　<em>■ 负</em>　□ 暂无战绩<template v-if="state.ladyHolder">　湖 · 湖中仙女</template></div>
        </div>
        <template v-else-if="seats.length">
          <header class="hud">
            <div class="track">
              <b>{{ period }}</b>
              <span>善良 {{ goodCount }}　邪恶 {{ seats.length-goodCount }}</span>
              <span>队长　{{ seatNo(state.leader) }} 号</span>
              <span>否决　{{ state.rejections }} / 5</span>
            </div>
            <div class="quests">
              <div v-for="(size,i) in sizes" :key="i" :class="{
                passed:state.quests[i]?.success,failed:state.quests[i]?.success===false,
                pending:i+1===state.round && !state.quests[i]
              }">
                <b>{{ i+1 }}　{{ state.quests[i] ? state.quests[i].success?'成功':'失败' : size+' 人' }}</b>
                <small>{{ state.quests[i] ? size+' 人 · '+state.quests[i].failCount+' 败票' : failsRequired(seats.length,i)===2?'双败':'单败' }}</small>
              </div>
            </div>
          </header>
          <div class="scene">
            <div class="room">
              <div class="backdrop" aria-hidden="true"></div>
              <div v-for="(p,i) in seats" :key="p.name" class="actor" :style="position(i)"
                :class="{talking:actor(p),chosen:crew.has(p.name)}" :title="[p.name,p.model].join(' · ')">
                <div class="sprite"></div>
                <b :class="{long:label(p).length>10}">{{ label(p) }}</b>
                <span v-if="state.ladyHolder===p.seat" class="lake" title="湖中仙女">湖</span>
                <span v-if="state.leader===p.name" class="crown">队长</span>
                <span v-if="ballot.has(p.name)" class="ballot" :class="{bad:!ballot.get(p.name)}">{{ ballot.get(p.name)?'赞成':'反对' }}</span>
              </div>
              <div v-if="hero" class="focus" :key="hero.name" :style="hero.style">
                <MonologueBubble :key="cursor" :note="note" />
                <div class="portrait">
                  <div class="sprite bust"></div>
                  <strong>{{ label(hero) }}</strong>
                </div>
              </div>
              <div v-else class="centre" :class="{bad:current.success===false || current.type==='team_rejected'}">
                <strong>{{ current.type==='quest_result' ? current.success?'任务成功':'任务失败' : phase }}</strong>
                <div v-if="current.type==='quest_result'">{{ current.failCount }} 张失败票</div>
                <div v-else-if="current.type==='lady_used'">移交 {{ current.target }} 号</div>
                <div v-else-if="current.type==='assassination'">锁定 {{ seatNo(current.target) }} 号</div>
                <div v-else-if="current.yes!=null">赞成 {{ current.yes }}　反对 {{ current.no }}</div>
              </div>
            </div>
            <article :key="cursor" :style="hero?.style">

              <div class="phase"><i></i>{{ phase }}　 /　 圆桌视角</div>
              <h2>{{ hero ? label(hero) : phase }}<small v-if="current.fallback">规则代行</small></h2>
              <div class="caption" aria-live="polite">
                <h3>{{ hero ? phase : '现场播报' }} <small v-if="pages.length>1">{{ page+1 }} / {{ pages.length }}</small></h3>
                <p><span v-for="(part,i) in words" :key="i" :class="{keyword:part.color}" :style="{color:part.color}">{{ part.word }}</span><i v-if="shown<fullLength">▍</i></p>
              </div>
            </article>
          </div>
        </template>
        <div v-else class="countdown">正在连接圆桌…</div>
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
.hud {flex:none;background:#0b1727fa;border:1px solid #ac8452;margin-bottom:1cqw}
.scene {display:grid;grid-template-columns:56fr 40fr;gap:1.2cqw;min-height:0;flex:1}
.room {position:relative;min-width:0;min-height:0;isolation:isolate;border:1px solid #316164;overflow:hidden;container-type:inline-size}
.backdrop {position:absolute;content:'';inset:0;background:linear-gradient(#00111c11,#02121d3d),url('../assets/inn.png') center/cover;image-rendering:pixelated;z-index:-2}
.night .backdrop {background-image:linear-gradient(#040d27aa,#05071a9c),url('../assets/den.png')}
.room:after {content:'';position:absolute;inset:12% 11%;z-index:-1;border-radius:50%;border:1px solid #8effe387;background:radial-gradient(ellipse,#082929b0,#082025cc);box-shadow:0 0 0 .6cqw #031c2199,inset 0 0 3cqw #0009}
.actor {position:absolute;transform:translate(-50%,-50%);width:13%;text-align:center}
.actor .sprite {width:100%;filter:drop-shadow(0 .4cqw .5cqw #000)}
.actor b {display:block;width:max-content;position:relative;left:50%;transform:translateX(-50%);color:var(--model);background:#041014f7;border:1px solid var(--model);font-size:1.95cqw;line-height:1.45;white-space:nowrap;margin-top:-3%;padding:0 .48cqw;box-shadow:0 .32cqw #05090d}
.actor:nth-child(n+10) b {font-size:1.83cqw}
.actor.talking .sprite {filter:drop-shadow(0 0 1.5cqw var(--glow)) brightness(1.24);animation:float 1s alternate infinite steps(4)}
.actor.talking b {color:#030c12;background:var(--model);font-weight:900}
.focus,.seal,.tally {position:absolute;top:49%;left:50%;transform:translate(-50%,-50%);z-index:36;width:41%;text-align:center}
.focus {display:flex;flex-direction:column;align-items:center;gap:1.65cqw}
.portrait {width:61%;padding:.7cqw;background:#05151f;border:2px solid var(--model);box-shadow:0 0 0 .5cqw #030910,0 0 4cqw color-mix(in srgb,var(--glow) 62%,transparent);animation:pop .22s steps(5)}
.bubble + .portrait {width:46%}
.focus:has(.bubble){top:51%}
.portrait .sprite {width:100%;background-color:#112939;background-image:url('../assets/busts.png'),radial-gradient(ellipse at bottom,color-mix(in srgb,var(--model) 45%,#0b1822),#071323);background-size:400% 400%,100% 100%;background-position:var(--x) var(--y),center}
.portrait.tense .sprite {background-image:url('../assets/panic.png')}
.bubble + .portrait strong {font-size:1.96cqw;letter-spacing:-.04em;text-align:center}
.portrait strong {display:block;background:var(--model);color:#021217;font-size:2.5cqw;line-height:1.5;padding:.2cqw;white-space:nowrap}

.seal,.tally {text-shadow:0 .3cqw #011;font-weight:800;color:#bcfff3;font-size:4.1cqw}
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
.result {display:flex;justify-content:center;gap:.62cqw;align-items:center}
.result em {color:#c2e3ee;font-style:normal}
.outro .sprite {height:7.5cqw}
.awards {display:grid;grid-template-columns:repeat(auto-fit,minmax(24cqw,1fr));gap:.9cqw;width:94%}
.awards div {display:grid;min-width:0;gap:.18cqw;padding:.65cqw 1.15cqw;background:#04141aeb;border-left:.25cqw solid var(--model,#58727e);position:relative}
.awards span {color:#ffda90;font-size:1.18cqw}
.awards b {font-size:1.55cqw;color:var(--model)}
.awards small {position:absolute;top:.73cqw;right:.75cqw;font-size:1.04cqw;color:#cadfef}
.vertical .card {gap:2cqw}
.vertical .card:not(.outro) {display:flex}
.vertical .card:not(.outro) .marquee,.vertical .form-key {align-self:center}
.vertical .marquee h1 {font-size:7.25cqw;margin:1cqw 0}
.vertical .lineup {width:100%;gap:1.4cqw}
.vertical .lineup:has(.member:nth-child(10)) {gap:.8cqw}
.vertical .member {padding:1.1cqw .35cqw}
.vertical .member .sprite {height:14cqw}
.vertical .member>b,.vertical .result {font-size:2.43cqw}
.vertical .kicker,.vertical .byline,.vertical .form-key {font-size:2.5cqw}
.vertical .outro .sprite {height:11cqw}
.vertical .outro .member {padding:.5cqw 0}
.vertical .outro:has(.member:nth-child(10)) .member b {font-size:2.1cqw}
.actor b {max-width:208%;overflow:hidden;text-overflow:ellipsis}
.actor b.long {font-size:1.6cqw;letter-spacing:-.045em}
.vertical .awards {grid-template-columns:1fr 1fr;gap:1.6cqw;width:100%}
.vertical .awards div {padding:1.3cqw 2cqw;border-left-width:.6cqw}
.vertical .awards b {font-size:3.1cqw}
.vertical .awards span {font-size:2.65cqw}
.vertical .awards small {font-size:2.35cqw;top:1.4cqw;right:1.3cqw}
.screen:has(.card,.cut,.countdown) {background-image:linear-gradient(#0618223b,#02101a97 54%,#020c19ed),url('../assets/sky.png')}
.screen:has(.cut) {background-image:radial-gradient(ellipse,#03213585,#020f24fa),url('../assets/sky.png')}
.countdown {color:#92ffe3;text-align:center}
.vertical .cut h1,.vertical .countdown b {font-size:21cqw}
.cover-title {position:absolute;left:5%;top:1%;color:#fff6c8;font-size:2.05cqw;line-height:1.2;letter-spacing:.08em;font-weight:1000;text-shadow:0 2px #041423}
.vertical .cover-title {top:11.5%;left:4%;right:18%;text-align:center;font-size:3.4cqw;line-height:1.2;white-space:nowrap;background:#04141fee;padding:.45cqw;z-index:90}
.printing * {animation:none!important;transition:none!important}
@keyframes float {to{transform:translateY(-.75cqw)}}
@keyframes pop {from{opacity:.4;transform:scale(.91)}}
@keyframes fadeIn {from{opacity:.5}}
@keyframes enter {from{opacity:.5;transform:translateX(.65cqw)}}
@media(prefers-reduced-motion:reduce){.forest *{animation:none!important}}
@media(max-width:720px){
 .tools,footer{gap:6px;padding:8px}
 .tools button,footer button,footer select{font-size:12px;padding:6px}
 footer input{order:6;flex-basis:100%}
 .tips{font-size:11px;line-height:1.5}
}
.vertical .caption p {font-size:3.5cqw;line-height:1.34;word-break:break-all}
/* Reserve the title strip before capture so exporting never moves the HUD. */
.vertical .safe:has(.scene) {padding-top:6.5cqw}
.vertical .card:has(.member:nth-child(10)) .member strong {font-size:1.94cqw;letter-spacing:-.025em}
.vertical .member strong.long {font-size:2.1cqw}
.vertical .card:has(.member:nth-child(10)) .member strong.long {font-size:1.55cqw}
.member strong {max-width:100%;overflow:hidden;text-overflow:ellipsis}
.member strong.long {letter-spacing:-.04em}
.screen {--signal:#ffdb88}
.vertical .outro .lineup {flex:none}
.vertical .member .sprite {max-width:100%}
.hud {padding:.8cqw 1cqw;display:flex;align-items:center;gap:1.8cqw;border-color:#977244}
.track {display:grid;grid-template-columns:1fr 1fr;gap:.6cqw 1.8cqw;font-size:1.16cqw;white-space:nowrap;color:#d7edf8}
.track b,.track span:nth-child(3){color:#ffdb88}
.quests {display:grid;flex:1;grid-template-columns:repeat(5,1fr);gap:.7cqw}
.quests div {text-align:center;color:#a9b6c6;background:#142334;box-shadow:inset 0 -.24cqw currentColor;padding:.42cqw 0 .55cqw;font-size:1.38cqw}
.quests small {display:block;font-size:1.06cqw}
.quests .pending {background:#322920;color:#ffd888}
.quests .passed {color:#6df4c4;background:#082f2b}
.quests .failed {color:#ff9197;background:#3a151f}
.room:after {background:repeating-radial-gradient(ellipse,#081831eb 0%,#111f36f7 46%,#684931 47%,#152539 48%);border-color:#edc676;box-shadow:0 0 0 .45cqw #140b09,0 0 0 .8cqw #a98249,inset 0 0 5cqw #080e12}
.backdrop {background-image:linear-gradient(135deg,#14134180,#060d217e),url('../assets/inn.png')}
.actor {width:12%}
.actor b {font-size:1.84cqw;letter-spacing:-.035em}
.actor.chosen .sprite {filter:drop-shadow(0 0 1cqw #ffc765)}
.actor.chosen b {box-shadow:0 .46cqw #ffca65}
.crown,.ballot {position:absolute;top:0;font-weight:900;color:#ffda83;background:#150f07;border:1px solid currentColor;font-size:1.94cqw;padding:.17cqw .42cqw}
.crown {left:-28%}
.ballot {right:-36%;color:#72ffbf;top:44%}
.centre {position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:#ffdb88;text-align:center;font-size:3cqw;text-shadow:0 .4cqw #041017}
.centre strong {display:block;font-size:5cqw;margin-bottom:1.2cqw}
.awards {grid-template-columns:repeat(auto-fit,minmax(24cqw,1fr))}
.vertical .hud {display:block;padding:1cqw}
.vertical .track {display:flex;justify-content:space-between;gap:.45cqw;font-size:2.15cqw;margin:.15cqw 0 .8cqw}
.vertical .quests div {font-size:2.68cqw;padding:.75cqw 0}
.vertical .quests small {font-size:2.15cqw}
.vertical .member strong {font-size:2.35cqw;letter-spacing:-.04em}
.vertical .awards div:last-child:nth-child(odd) {grid-column:1/-1}
.vertical .caption p {word-break:break-all}
.actor.talking .sprite {filter:drop-shadow(0 0 1.4cqw var(--model)) brightness(1.22)}
.lake {position:absolute;top:0;right:0;z-index:2;color:#d8fff9;background:#06485a;border:1px solid #6ff4ff;font:bold 1.28cqw/1.25 sans-serif;padding:0 .18em}
.actor .lake {right:-17%;top:24%;font-size:2.2cqw}
.recent {display:flex;gap:.32cqw;margin:.28cqw 0}
.recent i {width:1.2cqw;height:.54cqw;background:#324853}
.recent .won {background:var(--mint)}
.recent .lost {background:#ff8387}
.vertical .recent i {width:2.2cqw;height:.93cqw}
.vertical .member .lake {font-size:2.3cqw}
</style>
