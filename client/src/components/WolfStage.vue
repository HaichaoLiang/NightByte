<script setup>
import { computed, ref, watch, onUnmounted, onMounted } from 'vue'
import { monologue, neutralNote } from '../../../games/werewolf/monologue.js'
import { zh } from '../utils/zh'

const props = defineProps({ events: Array, players: Array, live: Boolean })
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
const playing = ref(props.live)
const speed = ref(1)
// A private note immediately precedes the same player's public action in the event stream.
const frames = computed(() => {
  const result = []
  for (const event of props.events) {
    if (['witch_save', 'witch_kill'].includes(event.type)) continue
    const previous = result.at(-1)
    if (previous?.type === 'thought' && (
      (['discussion', 'mayor_candidacy', 'witch_decision', 'wolf_chat'].includes(event.type)
        && previous.player === (event.playerName || event.player || event.witch)) ||
      event.type === 'seer_action'
    )) {
      result[result.length - 1] = { ...event, playerName: previous.player, privateNote: previous.thought }
    } else {
      result.push(event)
    }
  }
  return result
})
const seats = computed(() => frames.value[0]?.players || props.players || [])
const current = computed(() => frames.value[cursor.value] || {})
const actionRole = { seer_action: 'seer', witch_decision: 'witch' }
const speaker = computed(() => {
  const e = current.value
  const named = e.playerName || e.voter || e.player || e.witch
  if (named) return named
  const role = actionRole[e.type]
  if (role) return seats.value.find(p => p.role === role)?.name
  return ''
})
const active = computed(() => seats.value.find(p => p.name === speaker.value))
const phases = {
  guard_action:'守卫行动', election_start:'上警', campaign:'竞选发言', pk:'平票对决',
  explosion:'狼人自爆', hunter_shot:'开枪结算', last_words:'遗言', muted:'禁言',
  game_start:'入席', mayor_candidacy:'竞选警长', mayor_vote:'警长投票', vote_reason:'投票理由', mayor_elected:'警长当选',
  mayor_successor:'警徽移交', wolf_chat:'狼队密谈', night_start:'入夜', wolf_action:'狼人行动',
  seer_action:'预言家查验', witch_decision:'女巫行动', dawn:'天亮', discussion:'自由讨论',
  vote:'放逐投票', elimination:'放逐结果', runoff:'平票加投', no_elimination:'无人出局',
  provider_error:'渠道连续错误', budget_exceeded:'预算耗尽', withdrawal:'退水确认', explosion_expired:'自爆计划失效', model_pass:'模型跳过', budget_warning:'预算提醒',
  game_end:'终局', thought:'角色独白', narrator:'主持播报', error:'异常', game_paused:'比赛暂停', game_resumed:'比赛继续'
}
const state = computed(() => {
  const dead = new Set()
  let tied = []
  let mayor = ''
  let night = false
  let day = 0
  for (const e of frames.value.slice(0, cursor.value + 1)) {
    if (e.type === 'night_start') { night = true; day = e.round }
    if (e.type === 'election_start') night = false
    if (e.type === 'explosion') {
      dead.add(e.player)
      tied = []
      if (e.duringElection) mayor = ''
    }
    if (e.type === 'hunter_shot' && e.target) dead.add(e.target)
    if (e.type === 'dawn') {
      night = false
      for (const d of e.deaths || []) dead.add(d.name)
    }
    if (e.type === 'runoff') tied = e.tied || []
    if (['night_start','no_elimination','elimination'].includes(e.type)) tied = []
    if (e.type === 'elimination') dead.add(e.player)
    if (e.type === 'mayor_elected') mayor = e.player
    if (e.type === 'mayor_successor') mayor = e.to
  }
  return { dead, mayor, night, day, tied }
})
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
    case 'thought': return monologue(e.thought || e.message) || neutralNote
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
const seatIndex = computed(() => seats.value.indexOf(active.value))
const note = computed(() => monologue(current.value.privateNote))
const dialogue = computed(() => String(line.value || ''))
const shown = ref(0)
const page = ref(0)
const stage = ref(null)
const pageSize = ref(64)
function adjustPageSize() {
  const width = stage.value?.clientWidth || 1200
  pageSize.value = width < 400 ? 32 : width < 600 ? 46 : 64
}
let observer
onMounted(() => {
  if (!window.ResizeObserver) return
  observer = new ResizeObserver(adjustPageSize)
  observer.observe(stage.value)
  adjustPageSize()
})
onUnmounted(() => observer?.disconnect())
watch(pageSize, (size, oldSize) => {
  const index = Math.floor(page.value * oldSize / size)
  page.value = Math.min(index, pages.value.length-1)
})
const pages = computed(() => {
  const chunks = []
  function add(text, kind) {
    let part = ''
    for (const sentence of text.match(/[^。？！；!?\n]+[。？！；!?\n]*|[。？！；!?\n]+/gu) || []) {
      if (part && part.length + sentence.length > pageSize.value) {
        chunks.push({ text: part, kind })
        part = ''
      }
      part += sentence
      while (part.length > pageSize.value) {
        const split = part.lastIndexOf('，', pageSize.value - 1) + 1
        const end = split > pageSize.value * .65 ? split : pageSize.value
        chunks.push({ text: part.slice(0, end), kind })
        part = part.slice(end)
      }
    }
    if (part) chunks.push({ text: part, kind })
  }
  add(note.value, 'mind')
  add(dialogue.value, current.value.type === 'thought' ? 'mind' : 'speech')
  return chunks.length ? chunks : [{ text: '', kind: 'speech' }]
})
const chunk = computed(() => pages.value[page.value] || pages.value[0])
const fullLength = computed(() => chunk.value.text.length)
const previousMind = computed(() => {
  if (chunk.value.kind !== 'speech' || !note.value) return ''
  return pages.value.findLast(p => p.kind === 'mind')?.text
})
const revealPlayer = computed(() => {
  const e = current.value
  if (e.type === 'explosion') return seats.value.find(p => p.name === e.player)
  if (e.type === 'hunter_shot' && e.target) return seats.value.find(p => p.name === e.target)
  if (e.type === 'elimination') return seats.value.find(p => p.name === e.player)
  if (e.type === 'dawn' && e.deaths?.length) return seats.value.find(p => p.name === e.deaths[0].name)
  return null
})
const balloting = computed(() => ['mayor_vote','vote','runoff'].includes(current.value.type))
const counts = computed(() => {
  const result = new Map()
  if (!balloting.value) return result
  for (let i = cursor.value; i >= 0; i--) {
    const e = frames.value[i]
    if (e.type !== current.value.type) break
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
const vertical = ref(false)
const clean = ref(false)
function playbackKey(event) {
  if (!clean.value || event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key === 'Escape') clean.value = false
  else if (event.code === 'Space') play()
  else if (event.key === 'ArrowRight') step(1)
  else if (event.key === 'ArrowLeft') step(-1)
  else return
  event.preventDefault()
}
const reduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
const actorSize = computed(() => Math.min(16, 215 / Math.max(1,seats.value.length)))
function position(i) {
  const angle = i * Math.PI * 2 / seats.value.length - Math.PI / 2
  return {
    left: (50 + 39 * Math.cos(angle)) + '%',
    top: (50 + 36 * Math.sin(angle)) + '%',
    width: actorSize.value * (1 + .07 * Math.sin(angle)) + '%',
    zIndex: Math.round(55 + 40 * Math.sin(angle)),
  }
}
const atlas = new URL('../assets/actors.png', import.meta.url).href
function costume(i) {
  return { '--sprite': 'url(' + atlas + ')',
    '--x': (i % 4) * 100 / 3 + '%', '--y': (Math.floor(i / 4) % 4) * 100 / 3 + '%',
    '--tint': i >= 16 ? 'hue-rotate(145deg)' : 'none' }
}
let timer
let reveal
function clearPlayback() {
  clearTimeout(timer)
  clearInterval(reveal)
}
function next() {
  timer = null
  if (page.value + 1 < pages.value.length) page.value++
  else if (cursor.value + 1 < frames.value.length) seek(cursor.value + 1, playing.value)
  else if (!props.live || current.value.type === 'game_end') playing.value = false
}
watch([cursor, page, () => chunk.value.text, playing, speed], () => {
  clearPlayback()
  shown.value = playing.value && !reduced ? 0 : fullLength.value
  if (!playing.value) return
  if (shown.value < fullLength.value) {
    reveal = setInterval(() => {
      shown.value = Math.min(shown.value + 1, fullLength.value)
      if (shown.value >= fullLength.value) clearInterval(reveal)
    }, 42 / speed.value)
  }
  timer = setTimeout(next, Math.max(balloting.value ? 950 : 1800, fullLength.value * 130) / speed.value)
}, { immediate: true })
watch(() => frames.value.length, () => {
  if (playing.value && shown.value >= fullLength.value && !timer && frames.value.length > cursor.value+1) next()
})
onUnmounted(clearPlayback)
function seek(index, resume = false) {
  playing.value = resume
  cursor.value = Math.max(0, Math.min(index, frames.value.length - 1))
  page.value = 0
}
function step(direction) {
  playing.value = false
  if (direction === 1) next()
  else if (page.value) page.value--
  else {
    seek(cursor.value - 1)
    page.value = pages.value.length - 1
  }
}
function play() {
  if (!playing.value && (!props.live || current.value.type === 'game_end') &&
      cursor.value === frames.value.length - 1 && page.value === pages.value.length - 1) seek(0)
  playing.value = !playing.value
}
</script>

<template>
  <section ref="stage" class="forest" tabindex="-1" @keydown.self="playbackKey" :class="{night:state.night, vertical, clean}">
    <header><b>狼人杀</b><span>{{ state.day ? '第 ' + state.day + (state.night ? ' 夜' : ' 天') : '入席' }}</span>
      <div class="stage-actions">
        <div class="tools">
          <button @click="vertical=!vertical">{{ vertical ? '横屏' : '竖屏 9:16' }}</button>
          <button @click="clean=!clean; stage.focus({preventScroll:true})" title="隐藏后按空格播放或暂停，左右方向键翻页，Esc 恢复">{{ clean ? '显示控制栏' : '隐藏控制栏' }}</button>
        </div>
        <span>存活 {{ seats.length - state.dead.size }} / {{ seats.length }}</span>
      </div>
    </header>
    <div v-if="providerFailure" role="alert" class="budget-alert provider-alert">{{ providerFailure.message }}</div>
    <div v-else-if="budgetNotice" class="budget-alert" role="status">{{ budgetNotice }}</div>
    <div class="scene">
      <div class="room" :class="{crowded:seats.length > 12}">
        <div v-for="(p,i) in seats" :key="p.name" class="actor" :style="position(i)"
           :class="{talking:active===p, fallen:state.dead.has(p.name), dim:state.tied.length && !state.tied.includes(p.name), tied:state.tied.includes(p.name), right:position(i).left.slice(0,-1)>50}"
          :title="[p.name,zh(p.role),p.model].join(' · ')">
          <div class="sprite" :style="costume(i)"></div>
          <div class="chips" v-if="counts.has(p.name)"><i v-for="n in Math.ceil(counts.get(p.name))" :class="{ half: n > counts.get(p.name) }" :key="n"></i></div>
          <b>{{ state.mayor===p.name ? '♛ ' : '' }}{{ i+1 }}<span> {{ p.name }}</span></b>
        </div>
        <div v-if="balloting" class="tally">
          <b>{{ phases[current.type] }}</b>
          <span v-for="name in candidates.slice(0, 4)" :key="name">{{ name }}　{{ counts.get(name) || 0 }} 票</span>
        </div>
        <div v-else-if="revealPlayer" :key="cursor" class="flip">
          <strong>{{ revealPlayer.name }}</strong>
          <div class="sprite" :style="costume(seats.indexOf(revealPlayer))"></div>
          <b>{{ zh(revealPlayer.role) }}</b>
        </div>
        <div v-else-if="active" :key="seatIndex" class="closeup"
          :class="mood" :style="{ '--origin-x':position(seatIndex).left, '--origin-y':position(seatIndex).top }">
          <div class="portrait">
            <div class="sprite" :style="costume(seatIndex)"></div>
          </div>
          <div class="portrait-tag">
            <strong>{{ String(seatIndex + 1).padStart(2, '0') }}</strong>
            <span>{{ active.name }}</span>
          </div>
        </div>
        <div v-else class="seal">{{ phases[current.type] || '主持人' }}</div>
      </div>
      <article :key="cursor">
        <small><i class="signal" aria-hidden="true"></i>{{ phases[current.type] || '主持播报' }}　·　全知视角</small>
        <h2 :title="active?.name">{{ active ? (seatIndex+1) + ' 号　' + active.name : '主持人' }}</h2>
        <div v-if="active" class="identity" :title="active.model">{{ zh(active.role) }}</div>
        <div class="scroll" :key="page" aria-live="polite">
          <section v-if="previousMind" class="mind previous">
            <h3>角色独白</h3>
            <p>{{ previousMind }}</p>
          </section>
          <section :class="chunk.kind">
            <h3>{{ chunk.kind === 'mind' ? '角色独白' : current.type === 'wolf_chat' ? '狼队密谈' : ['discussion','mayor_candidacy','campaign','pk'].includes(current.type) ? '公开发言' : '现场播报' }}
              <small v-if="pages.length>1">{{ page+1 }} / {{ pages.length }}</small>
            </h3>
            <p>{{ chunk.text.slice(0, shown) }}<i v-if="shown < fullLength">▋</i></p>
          </section>
        </div>
      </article>
    </div>
    <footer>
      <button @click="step(-1)" :disabled="!cursor && !page">上一条</button>
      <button class="play" @click="play">{{ playing ? '暂停播放' : '播放' }}</button>
      <button @click="step(1)" :disabled="cursor+1 >= frames.length && page+1 >= pages.length">下一条</button>
      <input aria-label="观战进度" type="range" :max="Math.max(0,frames.length-1)" :value="cursor" @input="seek(+$event.target.value)" />
      <span>{{ frames.length ? cursor+1 : 0 }} / {{ frames.length }}</span>
      <select v-model.number="speed" aria-label="播放速度"><option v-for="n in [0.5,1,1.5,2,4]" :value="n">{{ n }} 倍</option></select>
    </footer>
  </section>
</template>

<style scoped>
.budget-alert.provider-alert { width: min(92%, 640px); white-space: normal; overflow-wrap: anywhere; color: #ffcece; border-color: #fd7878; background: #330e17; pointer-events: auto; user-select: text; }
.budget-alert { position:absolute; z-index:110; top:10%; left:50%; transform:translateX(-50%); background:#291d10; color:#ffdc84; border:1px solid #a88342; padding:4px 10px; font-size:13px; pointer-events:none; }
.forest {
  --mint: var(--accent, #62f6b1);
  --edge: #27423e;
  --panel: #0c1417;
  position: relative;
  container-type: inline-size;
  background: #060d10;
  border: 1px solid var(--edge);
  color: var(--text);
  margin: 8px 2px 22px;
}
.forest:focus-visible { outline: 1px solid var(--mint); }
header, footer {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 12px 18px;
  background: var(--panel);
  color: var(--text2);
}
header { border-bottom: 1px solid var(--edge); min-height: 59px; }
header b { color: var(--mint); font-size: 22px; letter-spacing: .14em; }
.stage-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  margin-left: auto;
  gap: 8px clamp(10px, 2cqw, 28px);
}
.stage-actions span { white-space: nowrap; font: 600 15px var(--mono); color: var(--text); }
.tools { display: flex; gap: 8px; }
.tools button, footer button, footer select {
  padding: 8px 13px;
  background: #111f22;
  color: #d1e8e2;
  border: 1px solid #36504e;
  cursor: pointer;
  font: 500 14px var(--font);
}
.tools button { font-size: 13px; }
.forest button:enabled:hover, footer select:hover { border-color: var(--mint); color: var(--mint); }
footer { border-top: 1px solid var(--edge); font-family: var(--mono); }
footer input { flex: 1; min-width: 100px; accent-color: var(--mint); }
footer button:disabled { opacity: .4; cursor: default; }
footer .play, footer .play:enabled:hover { background: var(--mint); color: #031611; border-color: var(--mint); font-weight: bold; }
.scene { display: grid; grid-template-columns: 60% minmax(0, 1fr); }
.room { position: relative; aspect-ratio: 1; width: 100%; min-width: 0; isolation: isolate; align-self: center; overflow: hidden; }
.room::before {
  content: '';
  position: absolute;
  inset: 0;
  background: url('../assets/den.png') center/cover;
  image-rendering: pixelated;
  transition: filter .45s steps(5);
}
.night .room::before { filter: brightness(.73) hue-rotate(26deg); }
.actor, .closeup, .seal { position: absolute; transform: translate(-50%,-50%); text-align: center; }
.sprite {
  background-image: var(--sprite);
  background-size: 400% 400%;
  background-position: var(--x) var(--y);
  image-rendering: pixelated;
  aspect-ratio: 1;
  filter: var(--tint);
}
.actor::before { content:''; position:absolute; inset:78% 12% 1%; border-radius:50%; background:#030810c9; box-shadow:0 3px 6px #050713; }
.actor b {
  font-size: clamp(11px,1.2vw,17px);
  position: absolute;
  bottom: -7px;
  left: 50%;
  transform: translateX(-50%);
  max-width: 139%;
  box-sizing: border-box;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: #061013f7;
  color: #ecfff9;
  border: 1px solid #55817b;
  padding: 1px 7px;
  line-height: 1.45;
  box-shadow: 0 2px #05090d;
}
.actor.right .sprite { scale: -1 1; }
.actor:not(.talking) { filter: brightness(.9) drop-shadow(0 3px 2px #0009); }
.actor.talking { filter: drop-shadow(0 0 3px #b2ffdc) drop-shadow(0 0 12px #22f9b4); }
.talking .sprite { animation: bob 1s infinite alternate steps(3); }
.talking b { background: var(--mint); color: #071610; }
.actor.fallen { filter: grayscale(1); opacity: .42; }
.fallen b { text-decoration: line-through; }
.actor.dim { opacity: .32; }
.actor.tied { filter: drop-shadow(0 0 6px #ff5e96); }
.crowded .actor b span { display: none; }
.closeup, .seal, .tally, .flip {
  left: 50%;
  top: 50%;
  z-index: 101;
  width: 38%;
  pointer-events: none;
}
.closeup {
  padding: 1%;
  background: #071416;
  border: 1px solid #5ec29e;
  box-shadow: 0 0 0 3px #050f12, 0 10px 24px #000b, 0 0 24px #37edac3b;
  animation: focus-in .32s steps(7) both;
}
.closeup::after {
  content: '';
  position: absolute;
  inset: -3px;
  --corner: linear-gradient(var(--mint),var(--mint));
  background:
    var(--corner) left top, var(--corner) right top,
    var(--corner) left bottom, var(--corner) right bottom,
    var(--corner) left top, var(--corner) right top,
    var(--corner) left bottom, var(--corner) right bottom;
  background-size: 11% 3px,11% 3px,11% 3px,11% 3px,3px 11%,3px 11%,3px 11%,3px 11%;
  background-repeat: no-repeat;
  pointer-events:none;
}
.portrait {
  aspect-ratio: 1;
  overflow: hidden;
  border: 1px solid #34725f;
  background: repeating-linear-gradient(transparent 0 3px,#04141933 3px 4px),
              radial-gradient(ellipse at 50% 80%,#207869,#0d302f 62%,#091a20);
}
.portrait .sprite {
  width: 100%;
  background-image: url('../assets/busts.png');
  animation: breathe 2.4s steps(4) infinite alternate;
}
.closeup.suspicious .sprite { background-image: url('../assets/doubt.png'); }
.closeup.tense .sprite { background-image: url('../assets/panic.png'); }
.portrait-tag { display: flex; align-items: center; gap: 8%; margin-top: 3%; font-size: clamp(12px,1.6cqw,23px); font-weight: bold; }
.portrait-tag strong { font: 800 1em/1.4 var(--mono); padding-inline: 7%; color: #051610; background: var(--mint); }
.portrait-tag span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; letter-spacing: .12em; }
.seal { font-size:clamp(16px,2.3vw,34px); text-shadow:0 2px 4px #000; color:var(--mint); letter-spacing:.12em; }
.tally,.flip { position:absolute; transform:translate(-50%,-50%); z-index:102; text-align:center; color:#effff7; text-shadow:2px 2px #040b12; }
.tally { display:grid; gap:3px; font-size:clamp(12px,1.7cqw,23px); max-height:38%; overflow:hidden; }
.tally b,.flip b { color:var(--mint); }
.tally span { font-family:var(--mono); }
.chips { position:absolute; bottom:12%; left:50%; transform:translateX(-50%); display:flex; flex-wrap:wrap; justify-content:center; width:98%; }
.chips i { width:13px; height:13px; background:var(--mint); border:2px solid #185745; box-shadow:inset -2px -2px #27bc89,0 2px #061b12; animation:drop .28s steps(4); }
.flip { width:29%; background:#0c1c20; border:4px double var(--mint); padding:5px; animation:flip .55s steps(7); font-size:clamp(13px,2cqw,29px); }
article {
  min-width: 0;
  overflow-wrap: anywhere;
  border-left: 1px solid var(--edge);
  background: linear-gradient(150deg,#112323 0%,#0a1317 45%,#090e12);
  padding: clamp(16px,3cqw,48px) 6% 18px;
  animation: slide .25s steps(5);
}
.signal {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin: 0 11px 2px 0;
  background: var(--mint);
  box-shadow: 0 0 8px #53efb789;
}
article small { color: var(--mint); letter-spacing: .1em; }
article h2 { color: #f2fffa; font-size:clamp(24px,2.7cqw,40px); margin:12px 0 0; }
article h2, .identity { overflow-wrap: anywhere; }
.identity { font:15px/1.5 var(--mono); color:#a3bdbc; margin-top:5px; }
.scroll { overflow-wrap:anywhere; scrollbar-color:#44846b #0a1516; }
.mind,.speech { margin-top:18px; padding:14px 18px; border:1px solid #25393b; }
.mind { background:#161c2a; color:#dadcf8; border-left:3px solid #a499ec; }
.mind.previous { opacity:.78; }
.speech { background:#0d1b1c; color:#edfaf5; border-top:2px solid var(--mint); animation:slide .2s steps(4); }
article h3 { font-size:14px; margin:0 0 8px; color:#bdb3ff; }
article .speech h3, article i { color:var(--mint); }
article h3 small { float:right; letter-spacing:0; color:inherit; }
article p { font-size:clamp(17px,1.65cqw,25px); line-height:1.62; color:inherit; white-space:pre-wrap; }
article .mind p { font-size:clamp(14px,1.28cqw,19px); line-height:1.5; }
article i { animation:blink .6s steps(2) infinite; }
@keyframes focus-in{from{left:var(--origin-x);top:var(--origin-y);transform:translate(-50%,-50%) scale(.3)}}
@keyframes bob{to{transform:translateY(-5px)}}
@keyframes slide{from{opacity:.3;transform:translateX(8px)}}
@keyframes blink{to{opacity:0}}
@keyframes breathe{to{transform:translateY(-1.5%) scale(1.015)}}
@keyframes drop{from{transform:translateY(-32px);opacity:0}}
@keyframes flip{from{transform:translate(-50%,-50%) rotateY(90deg)}}
@container(max-width:820px){
  .actor b{font-size:clamp(10px,2.2cqw,15px);padding:0 3px}
  .portrait-tag{font-size:clamp(12px,3.3cqw,19px)}
  .seal{font-size:clamp(16px,4.3cqw,28px)}
  .tally{font-size:clamp(11px,3cqw,17px)}
  .scene{grid-template-columns:1fr}
  article{border-left:none;border-top:1px solid var(--edge);padding:16px;min-height:210px}
  footer input{flex-basis:100%;order:6}
}
.vertical{max-width:min(100%,540px);margin-inline:auto;aspect-ratio:9/16;display:flex;flex-direction:column}
.vertical .scene{display:flex;flex-direction:column;flex:1}
.vertical .room{flex:none}
.vertical article{border:0;padding:3% 5%;flex:1}
.vertical article h2{font-size:22px;margin:2px 0}
.vertical article p{font-size:16px}
.vertical article .mind,.vertical article .speech{padding:9px 12px;margin-top:9px}
.vertical article .mind p{font-size:14px}
.vertical footer{gap:6px;padding:8px}
.vertical footer input{order:7;flex-basis:100%}
.vertical .actor b{font-size:11px;padding:0 2px}
.clean footer{display:none}
.clean .tools{opacity:0}
.clean header:hover .tools,.clean .tools:focus-within{opacity:1}
@container(max-width:780px){
article{padding:14px}
article h2{margin:4px 0}
article .mind,article .speech{margin-top:12px;padding:12px}
header,footer{font-size:13px;gap:6px;padding:8px}
header b{font-size:18px}
footer button,footer select{padding:6px;font-size:13px}
}
@media(prefers-reduced-motion:reduce){.forest *{animation:none!important}}
.forest.clean.vertical{height:auto;aspect-ratio:9/16}
.forest.clean.vertical .scene{min-height:0}
.forest.clean.vertical article{min-height:0;overflow:auto}
.forest.clean.vertical .scroll{min-height:0;overflow:auto}
.forest.clean.vertical article .identity{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;flex-shrink:0}
.forest.vertical .room{aspect-ratio:1}
.vertical .portrait-tag{font-size:clamp(12px,3.3cqw,18px)}
.vertical .seal{font-size:clamp(16px,4.3cqw,24px)}
.forest.vertical article .scroll{font-size:clamp(14px,3.3cqw,18px)}
.forest.vertical article .speech p{font-size:inherit}
.forest.vertical article .mind p{font-size:clamp(13px,3cqw,16px)}
.forest.vertical .tally{font-size:clamp(10px,3.1cqw,15px)}
.forest.vertical .flip{font-size:clamp(12px,3.6cqw,18px)}
@container(max-width:450px){
  .stage-actions { width:100%; justify-content:space-between; }
  .tools button { padding:6px 8px; font-size:12px; }
  .stage-actions span { font-size:13px; }
  .forest article{padding:8px}
  .forest article .mind,.forest article .speech{margin-top:5px;padding:5px 9px}
  .forest article h3{margin-bottom:3px}
  .forest .actor b{font-size:10px;padding:0 3px}
  .forest .chips i{width:7px;height:7px;border-width:1px}
}
.chips i.half{clip-path:inset(0 50% 0 0)}
</style>
