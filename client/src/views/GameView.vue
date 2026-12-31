<template>
  <div class="game-view">
    <div v-if="!isStatic && !saveWarning && (isLive ? sseState.status === 'finished' : game && game.status !== 'running')" class="replay-actions">
      <button class="btn-danger" :disabled="deleting" @click="removeReplay">{{ deleting ? '删除中…' : '删除对局' }}</button>
    </div>
    <div v-if="saveWarning" role="alert" class="error">
      {{ saveWarning }}
      <button class="btn-warning" :disabled="saving" @click="retrySave">{{ saving ? '保存中…' : '重试保存' }}</button>
    </div>
    <div v-if="loading" class="loading">正在加载对局…</div>
    <div v-else-if="error" class="error">{{ error }}</div>

    <template v-else-if="(isLive ? sseState.gameType : game?.game_type) === 'werewolf'">
      <WolfStage :game-id="id" :finished="!isLive || sseState.status === 'finished'" :events="isLive ? liveEvents : logs" :players="inspectorPlayers" :live="isLive" />
      <div v-if="isLive" class="game-controls">
        <button v-if="sseState.status === 'running'" class="btn-warning btn-large" @click="pause">暂停比赛</button>
        <button v-if="sseState.status === 'paused'" class="btn-primary btn-large" @click="resume">继续比赛</button>
        <button v-if="['running','paused'].includes(sseState.status)" class="btn-danger btn-large" @click="stop">结束比赛</button>
      </div>
      <details>
        <summary>完整记录与会话检查</summary>
        <StatusBar :state="isLive ? sseState : finishedState" />
        <PlayerChips :players="inspectorPlayers" :selectedIndex="selectedPlayer" @select="selectPlayer" />
        <SessionInspector v-if="selectedPlayer >= 0" :session="selectedSession" :playerName="selectedPlayerName"
          :playerRole="selectedPlayerRole" @close="selectedPlayer = -1" />
        <LiveFeed :events="isLive ? liveEvents : logs" :players="inspectorPlayers" :running="false" gameType="werewolf" />
      </details>
    </template>
    <template v-else-if="(isLive ? sseState.gameType : game?.game_type) === 'avalon'">
      <AvalonStage :game-id="id" :finished="!isLive || sseState.status === 'finished'" :events="isLive ? liveEvents : logs" :live="isLive" />
      <div v-if="isLive" class="game-controls">
        <button v-if="sseState.status === 'running'" class="btn-warning btn-large" @click="pause">暂停比赛</button>
        <button v-if="sseState.status === 'paused'" class="btn-primary btn-large" @click="resume">继续比赛</button>
        <button v-if="['running','paused'].includes(sseState.status)" class="btn-danger btn-large" @click="stop">结束比赛</button>
      </div>
      <details>
        <summary>公开记录与接口诊断</summary>
        <StatusBar :state="isLive ? sseState : finishedState" />
        <RoundCards :events="isLive ? liveEvents : logs" :currentRound="isLive ? sseState.round : 0" gameType="avalon" />
        <LiveFeed :events="isLive ? liveEvents : logs" :running="false" gameType="avalon" />
      </details>
    </template>
    <!-- LIVE MODE -->
    <template v-else-if="isLive">
      <div class="detail-header">
        <h2>对局进行中</h2>
        <StatusBar :state="sseState" />

        <PlayerChips
          :players="inspectorPlayers"
          :selectedIndex="selectedPlayer"
          @select="selectPlayer"
        />

        <SessionInspector
          v-if="selectedPlayer >= 0"
          :session="selectedSession"
          :playerName="selectedPlayerName"
          :playerRole="selectedPlayerRole"
          @close="selectedPlayer = -1"
        />

        <div class="game-controls">
          <button v-if="sseState.status === 'running'" class="btn-warning btn-large" @click="pause">暂停</button>
          <button v-if="sseState.status === 'paused'" class="btn-primary btn-large" @click="resume">继续</button>
          <button v-if="sseState.status === 'running' || sseState.status === 'paused'" class="btn-danger btn-large" @click="stop">结束对局</button>
        </div>
      </div>

      <RoundCards :events="liveEvents" :currentRound="sseState.round" :gameType="sseState.gameType" />

      <LiveFeed
        :events="liveEvents"
        :running="sseState.status === 'running' || sseState.status === 'paused'"
        :gameType="sseState.gameType"
      />
    </template>

    <!-- FINISHED MODE (same LiveFeed, just from DB logs) -->
    <template v-else-if="game">
      <StatusBar :state="finishedState" />

      <PlayerChips
        :players="inspectorPlayers"
        :selectedIndex="selectedPlayer"
        @select="selectPlayer"
      />

      <SessionInspector
        v-if="selectedPlayer >= 0"
        :session="selectedSession"
        :playerName="selectedPlayerName"
        :playerRole="selectedPlayerRole"
        @close="selectedPlayer = -1"
      />

      <RoundCards :events="logs" :currentRound="0" :gameType="game.game_type" />

      <LiveFeed :events="logs" :running="false" :gameType="game?.game_type" />
    </template>
  </div>
</template>

<script setup>
import { useRouter } from 'vue-router'
import { useGameDeletion } from '../composables/useGameDeletion'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useGameSSE } from '../composables/useGameSSE'
import { fetchGame, fetchGameLogs, isStatic } from '../composables/useApi'
import { formatTokens } from '../utils/format'
import AvalonStage from '../components/AvalonStage.vue'
import WolfStage from '../components/WolfStage.vue'
import StatusBar from '../components/StatusBar.vue'
import LiveFeed from '../components/LiveFeed.vue'
import RoundCards from '../components/RoundCards.vue'
import PlayerChips from '../components/PlayerChips.vue'
import SessionInspector from '../components/SessionInspector.vue'

const props = defineProps({
  id: { type: String, required: true },
})

const game = ref(null)
const logs = ref([])
const loading = ref(true)
const error = ref(null)
const isLive = ref(false)

const { events: liveEvents, state: sseState, connectToStream, disconnect, pause, resume, stop } = useGameSSE()

const router = useRouter()
const { deleting, deleteGames } = useGameDeletion()

async function removeReplay() {
  try {
    const row = isLive.value ? await fetchGame(props.id) : game.value
    if (await deleteGames([row])) await router.replace('/games')
  } catch (err) {
    window.alert(err.message)
  }
}

const saving = ref(false)
const saveWarning = computed(() => isLive.value ? sseState.value.saveError : game.value?.saveError)

async function retrySave() {
  saving.value = true
  try {
    const res = await fetch('/api/games/' + props.id + '/retry-save', {method:'POST'})
    if (res.ok) {
      sseState.value.saveError = ''
      if (game.value) game.value.saveError = ''
    } else {
      window.alert((await res.json()).error)
    }
  } catch {
    window.alert('保存失败，请检查本机服务。')
  } finally {
    saving.value = false
  }
}

// Session inspector
const selectedPlayer = ref(-1)
const sessionsData = ref({ sessions: {}, players: [] })
let sessionPollInterval = null

function selectPlayer(index) {
  selectedPlayer.value = selectedPlayer.value === index ? -1 : index
  if (selectedPlayer.value >= 0) fetchSessions()
}

async function fetchSessions() {
  const gameId = sseState.value.gameId || props.id
  if (!gameId) return
  try {
    const res = await fetch(`/api/games/${gameId}/sessions`)
    if (res.ok) sessionsData.value = await res.json()
  } catch {}
}

const inspectorPlayers = computed(() => {
  // Live game: use SSE players + live sessions
  // Finished game: use reconstructed players (with correct alive state)
  const ssePlayers = sseState.value.players
  const raw = ssePlayers?.length ? ssePlayers
    : (finalPlayers.value.length ? finalPlayers.value : sessionsData.value.players || [])
  const players = Array.isArray(raw) ? raw : []

  const dbSessionStats = game.value?.session_stats || {}
  return players.map((p, i) => {
    const idx = p.index ?? i
    const key = `player:${idx}:${p.name}`
    const liveSession = sessionsData.value.sessions[key]
    const dbStats = dbSessionStats[key]
    return { ...p, index: idx, tokens: liveSession?.tokens || dbStats?.tokens || null }
  })
})

const selectedSession = computed(() => {
  if (selectedPlayer.value < 0) return null
  const player = inspectorPlayers.value.find(p => p.index === selectedPlayer.value)
  if (!player) return null
  const key = `player:${player.index}:${player.name}`
  // Live game: from SSE sessions. Finished game: from DB session_stats
  return sessionsData.value.sessions[key] || game.value?.session_stats?.[key] || null
})

const selectedPlayerName = computed(() => {
  const p = inspectorPlayers.value.find(p => p.index === selectedPlayer.value)
  return p?.name || ''
})

const selectedPlayerRole = computed(() => {
  const p = inspectorPlayers.value.find(p => p.index === selectedPlayer.value)
  return p?.role || ''
})

// Rebuild alive state from logs (DB players may have stale alive flags)
const finalPlayers = computed(() => {
  const players = (game.value?.players || []).map(p => ({ ...p, alive: true }))
  for (const event of logs.value) {
    // Day vote elimination
    if (event.type === 'hunter_shot' && event.target) {
      const victim = players.find(p => p.name === event.target)
      if (victim) victim.alive = false
    }
    if (event.type === 'elimination' || event.type === 'explosion') {
      const idx = players.findIndex(p => p.name === event.player)
      if (idx >= 0) players[idx].alive = false
    }
    // Dawn: deaths from wolf attacks and/or witch poison
    if (event.type === 'dawn' && Array.isArray(event.deaths)) {
      for (const d of event.deaths) {
        const idx = players.findIndex(p => p.name === d.name)
        if (idx >= 0) players[idx].alive = false
      }
    }
  }
  return players
})

const finishedState = computed(() => {
  if (!game.value) return {}
  const g = game.value
  const players = finalPlayers.value

  // Count alive/dead from reconstructed state
  const aliveWolves = players.filter(p => p.alive && (p.party === 'werewolf')).length
  const aliveVillagers = players.filter(p => p.alive && (p.party === 'villager')).length

  // Two Rooms: compute final room sizes from logs
  let roomACount = null, roomBCount = null
  if ((g.game_type === 'two-rooms') && logs.value?.length) {
    const roomHeaders = logs.value.filter(e => e.type === 'room_header')
    if (roomHeaders.length) {
      // Last room headers are the final state
      const lastA = [...roomHeaders].reverse().find(h => h.room === 'A')
      const lastB = [...roomHeaders].reverse().find(h => h.room === 'B')
      if (lastA) roomACount = (lastA.playerNames || lastA.players || '').split(',').length
      if (lastB) roomBCount = (lastB.playerNames || lastB.players || '').split(',').length
    }
  }

  return {
    status: 'finished',
    gameType: g.game_type || 'secret-dictator',
    gameId: g.id,
    round: g.rounds || (g.game_type==='avalon' ? logs.value.at(-1)?.round : 0) || 0,
    winner: g.winner,
    players,
    roomACount,
    roomBCount,
    // Secret Dictator
    liberalPolicies: g.policies_liberal || 0,
    fascistPolicies: g.policies_fascist || 0,
    electionTracker: 0,
    // Werewolf
    aliveWolves,
    aliveVillagers,
    aliveTotal: aliveWolves + aliveVillagers,
    totalWolves: players.filter(p => p.party === 'werewolf').length,
    totalVillagers: players.filter(p => p.party === 'villager').length,
    // Tokens
    tokensInput: g.tokens_input || 0,
    tokensOutput: g.tokens_output || 0,
    tokensCacheRead: g.tokens_cache_read || 0,
    tokensCacheWrite: g.tokens_cache_write || 0,
    tokensTotalSent: g.tokens_total_sent || 0,
    apiCalls: g.api_calls || 0,
  }
})

async function loadFinishedGame() {
  const [recording, events] = await Promise.all([
    fetchGame(props.id),
    fetchGameLogs(props.id),
  ])
  if (!Array.isArray(events) || !events.length) throw new Error('本局没有可播放的回放记录。')
  game.value = recording
  logs.value = events
  isLive.value = false
}

onMounted(async () => {
  try {
    if (isStatic) {
      await loadFinishedGame()
    } else {
      const statusRes = await fetch('/api/status')
      const status = await statusRes.json()
      const isRunning = status.games?.some(g => g.id === props.id)

      if (isRunning) {
        isLive.value = true
        connectToStream(props.id)
        sessionPollInterval = setInterval(fetchSessions, 2000)
        fetchSessions()
      } else {
        await loadFinishedGame()
      }
    }
  } catch (e) {
    error.value = '对局加载失败：' + e.message
  }
  loading.value = false
})

onUnmounted(() => {
  disconnect()
  if (sessionPollInterval) clearInterval(sessionPollInterval)
})
</script>

<style scoped>
.replay-actions { display:flex; justify-content:flex-end; margin-bottom:12px; }
.replay-actions button { padding: .5rem .9rem; }
.game-view:has(.forest) > .game-controls {
  margin: 16px 2px;
  gap: 12px;
}
.game-view:has(.forest) > .game-controls button {
  padding: 10px 20px;
  font-size: 15px;
  border: 1px solid currentColor;
  background: var(--bg2);
  box-shadow: none;
}
.game-view:has(.forest) .btn-warning { color: var(--accent); }
.game-view:has(.forest) .btn-danger { color: #ff838c; }
.game-view:has(.forest) .btn-primary { color: var(--accent); }
.game-view:has(.forest) > .game-controls button:hover { background: var(--bg3); }
</style>
