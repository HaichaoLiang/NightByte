<template>
  <div class="new-game">
    <h1>新建对局</h1>

    <div class="game-selector">
      <div
        v-for="g in games"
        :key="g.id"
        class="game-card-wrap"
      >
        <button
          class="game-card"
          :class="{ selected: gameType === g.id }"
          @click="gameType = g.id"
        >
          <span class="cast" :class="g.id" aria-hidden="true"></span>
          <span class="game-card-name">{{ g.name }}</span>
          <span class="game-card-desc">{{ g.desc }}</span>
        </button>
        <button class="info-btn" @click.stop="toggleInfo(g.id)" :class="{ active: openInfo === g.id }">i</button>
        <div v-if="openInfo === g.id" class="info-popover" @click.stop>
          <button class="info-close" @click.stop="openInfo = null">&times;</button>
          <h4>{{ g.name }}</h4>
          <p class="info-rules">{{ g.rules }}</p>
          <div class="info-tokens">
            <span class="info-token-label">预计 Token 用量：</span>
            <span class="info-token-val">{{ g.tokenEstimate }}</span>
          </div>
        </div>
      </div>
    </div>

    <p v-if="!availableModels.length" class="battle-warn">请前往 <router-link to="/settings">模型设置</router-link> 配置密钥并启用模型。</p>
    <div class="match-setup">
      <section class="options-stack">
        <h2>对局设置</h2>
        <div class="form-group player-count">
          <label>玩家: {{ playerCount }}</label>
          <input type="range" v-model.number="playerCount" :min="minPlayers" :max="maxPlayers" />
        </div>

        <template v-if="bySeat">
          <template v-if="avalon">
            <div class="form-group">
              <label for="debate">提队后讨论</label>
              <select id="debate" v-model.number="discussionRounds">
                <option :value="1">一轮 · 全员依次发言</option>
                <option :value="0">跳过讨论，直接投票</option>
              </select>
              <small>五次任务人数　{{ avalonRoles.questSizes(playerCount).join(' / ') }}{{ playerCount>=7?'　第四次需双败':'' }}</small>
            </div>
            <div class="form-group">
              <label><input v-model="includeMordred" type="checkbox" :disabled="!canMordred"> 莫德雷德 · 梅林不可见</label>
              <label><input v-model="includeOberon" type="checkbox" :disabled="!canOberon"> 奥伯伦 · 与邪恶队友互不可见</label>
              <label><input v-model="includeLady" type="checkbox"> 湖中仙女 · 第 2、3、4 次任务后若继续组队，私查阵营</label>
              <small>分别替换一名爪牙。7 人起可选其一，10 人可同时启用。</small>
            </div>
          </template>
          <template v-else>
          <div class="form-group" v-if="[9,12].includes(playerCount)">
            <label for="variant">身份板型</label>
            <select id="variant" v-model="variant">
              <option value="standard">标准局</option>
              <option v-if="playerCount===9" value="guard">守卫局 · 守卫替换一名平民</option>
              <option v-else value="king">狼王守卫局 · 狼王替换一名狼人</option>
            </select>
          </div>
          <div class="form-group">
            <label for="antidote">女巫自救</label>
            <select id="antidote" v-model="witchSelf">
              <option value="first">仅首夜可自救</option>
              <option value="never">全程不可自救</option>
            </select>
          </div>
          <div class="form-group">
            <label for="election">警长竞选</label>
            <select id="election" v-model="electMayor">
              <option :value="null">按人数（8 人起开启）</option>
              <option :value="true">开启</option>
              <option :value="false">关闭</option>
            </select>
          </div>
          </template>
          <div class="form-group">
            <label for="pace">每局请求最小间隔</label>
            <select id="pace" v-model.number="intervalMs">
              <option :value="0">连续调用</option>
              <option :value="4200">4.2 秒（约 14 次／分钟）</option>
              <option :value="6500">6.5 秒（约 9 次／分钟）</option>
              <option :value="13000">13 秒（约 4 次／分钟）</option>
            </select>
          </div>
          <div class="form-group">
            <label for="budget">单局 Token 预算</label>
            <input id="budget" type="number" min="1" step="1" v-model.number="tokenBudget" />
            <small>默认预算为 5–6 人 100 万、7 人 200 万、8 人 300 万、9–12 人 400 万。</small>
            <button v-if="customBudget !== null" type="button" @click="customBudget = null">恢复默认（{{ suggestedBudget / 10000 }} 万）</button>
            <small>用到 80% 时提醒，达到上限后结束本局。最后一次请求可能超出预算。</small>
          </div>
          <div class="form-group">
            <label for="history-rounds">完整保留最近几轮</label>
            <input id="history-rounds" type="number" min="1" max="15" v-model.number="historyRounds" />
            <small>更早的轮次用各座位独立的摘要替代。</small>
          </div>
          <div class="roster">
            <p>{{ composition }}</p>
            <h3>模型入座 · 身份盲抽</h3>
            <p>开局后随机发牌，座号与模型固定。每位玩家独立接收信息。</p>
            <label class="repeat-choice"><input type="checkbox" v-model="reuse" /> 允许多个座位使用同一模型</label>
            <div class="seat-list">
              <label v-for="(_, i) in playerCount" :key="i" class="form-group">
                <span>{{ i + 1 }} 号</span>
                <select :value="seatModels[i]" @change="assignSeat(i, $event.target.value)" :aria-label="(i+1)+' 号模型'">
                  <option value="" disabled>请选择模型</option>
                  <option v-for="m in availableModels" :key="m.value" :value="m.value">{{ m.label }}</option>
                </select>
              </label>
            </div>
            <p v-if="!ready" class="battle-warn">请为所有座位选择模型。可用模型不足时，可开启模型复用或在设置中添加模型。</p>
          </div>
        </template>
        <template v-else>
        <div class="form-group">
          <label>{{ factionLabels.good }} 模型</label>
          <select v-model="modelGood">
            <option v-for="m in availableModels" :key="m.value" :value="m.value">{{ m.label }}</option>
          </select>
        </div>

        <div class="form-group">
          <label>{{ factionLabels.evil }} 模型</label>
          <select v-model="modelEvil">
            <option v-for="m in availableModels" :key="m.value" :value="m.value">{{ m.label }}</option>
          </select>
        </div>

        </template>
        <div class="form-group" v-if="gameType === 'secret-dictator'">
          <label>身份称谓</label>
          <select v-model="termsKey">
            <option value="neutral">中性（独裁者）</option>
            <option value="original">原版（独裁者）</option>
            <option value="fantasy">奇幻（暗影领主）</option>
          </select>
        </div>

        <div class="form-group" v-if="gameType === 'secret-dictator'">
          <label>对局长度</label>
          <select v-model="gameLength">
            <option value="short">短局（3 / 4）</option>
            <option value="medium">中局（4 / 5）</option>
            <option value="standard">标准局（5 / 6）</option>
          </select>
        </div>

        <div class="form-group thoughts-option">
          <label>
            <input type="checkbox" v-model="enableThoughts" />
            <span v-if="wolf">心理分析与推理关系（仅观众可见，会增加 Token 用量）</span>
            <span v-else-if="avalon">角色独白（观众可见，会增加 Token 用量）</span>
            <span v-else>私下分析（发言前生成分析，会增加 Token 用量）</span>
          </label>
        </div>
        <div v-if="wolf" class="form-group thoughts-option">
          <label><input type="checkbox" v-model="enableDigest"> 局势板与本人公开记录（增加输入 Token）</label>
          <label><input type="checkbox" v-model="enableFactCheck"> 事实核查（发言或投票理由有误时重问一次）</label>
        </div>
        <button
          class="btn-primary btn-large"
          :disabled="starting || !ready"
          @click="launchGame"
        >
          {{ starting ? '启动中…' : '开始游戏' }}
        </button>

      </section>

      <section class="battle-section">
        <h2>批量对战</h2>
        <p v-if="bySeat" class="battle-desc">沿用左侧座位模型，每局重新盲抽身份。多局同时运行，请留意服务商共享额度。</p>
        <p v-else class="battle-desc">两个模型轮换阵营，连续进行多场对局。</p>

        <div class="battle-config">
          <div class="form-group">
            <label>局数</label>
            <div class="battle-count">
              <button v-for="n in [2, 4, 10, 20]" :key="n"
                class="count-btn" :class="{ active: battleCount === n }"
                @click="battleCount = n"
              >{{ n }}</button>
              <input type="number" v-model.number="battleCount" min="2" max="50" step="2" class="count-input" />
            </div>
          </div>
        </div>

        <button
          class="btn-primary btn-large btn-battle"
          :disabled="battling || !ready || (!bySeat && modelGood === modelEvil)"
          @click="launchBattle"
        >
          {{ battling ? `启动中… (${battleProgress}/${battleCount})` : `开始 ${battleCount} 局对战` }}
        </button>
        <p v-if="!bySeat && modelGood === modelEvil" class="battle-warn">批量对战需要选择两个不同的模型。</p>
      </section>
    </div>
  </div>
</template>

<script setup>
import { defaultTokenBudget, defaultHistoryRounds } from '../../../games/werewolf/budget.js'
import * as avalonRoles from '../../../games/avalon/roles.js'
import { lineup, roleNames } from '../../../games/werewolf/roles.js'
import { ref, computed, watch, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { TERMS_PRESETS } from '../utils/constants'
import { shortModel } from '../utils/format'

const router = useRouter()

const GAME_DEFAULTS = {
  'secret-dictator': { playerCount: 5, enableThoughts: false },
  'avalon': { playerCount:9, enableThoughts:false },
  'werewolf': { playerCount: 7, enableThoughts: true },
  'two-rooms': { playerCount: 8, enableThoughts: true },
  'undercover': { playerCount: 4, enableThoughts: true },
}

const games = [
  {
    id:'avalon', name:'阿瓦隆', icon:'⚔',
    desc:'秘密身份，圆桌组队，刺杀梅林。',
    rules:'5–10 人。队长轮流提队，全员过半同意才能执行任务。连续五次否决或三次任务失败，邪恶胜。三次成功还要躲过刺客。7 人起第四次任务要两张失败票。',
    tokenEstimate:'9 人局默认 400 万 Token',
  },
  {
    id: 'werewolf', name: '狼人杀', icon: '\u{1F43A}',
    desc: '昼夜交替，在谎言中找出狼人。',
    rules: '5–12 人身份盲抽。守卫、狼队、女巫、预言家依次行动。首夜后可选警长再公布死讯，警长决定发言方向并持 1.5 票。狼人清空神职或平民获胜，好人清除所有狼人获胜。平票加赛后仍平票则无人出局。',
    tokenEstimate: '随人数、发言长度和天数变化',
  },
  {
    id: 'two-rooms', name: '两室一弹', icon: '\u{1F4A3}',
    desc: '两个房间，两支队伍，三轮人质交换。',
    rules: '蓝队保护总统，红队设法让爆破手接近总统。每轮讨论、选队长并交换人质。展示身份牌可验证，口头声明可能是谎言。三轮后总统和爆破手同房则红队胜。',
    tokenEstimate: '~100k Tokens／局',
  },
  {
    id: 'undercover', name: '谁是卧底', icon: '\u{1F575}',
    desc: '四人各执一词，找出与众不同的那个人。',
    rules: '平民拿到相同的词，卧底拿到近义词。所有人都不知道自己的身份。轮流描述后讨论并投票，平民淘汰卧底即胜，卧底活到最后两人即胜。',
    tokenEstimate: '~15-25k Tokens／局',
  },
  {
    id: 'secret-dictator', name: '秘密独裁者', icon: '\u{1F3DB}',
    desc: '隐藏身份，组阁投票，左右政策走向。',
    rules: '总统提名总理，全员表决。通过后总统抽三张政策牌弃一张，总理从余牌中执行一张。标准局自由派通过五项政策或处决独裁者获胜，法西斯通过六项政策或在通过三项后让独裁者当选总理获胜。',
    tokenEstimate: '~200k Tokens／局',
  },
]

const gameType = ref('werewolf')
const playerCount = ref(GAME_DEFAULTS['werewolf'].playerCount)
const termsKey = ref('neutral')
const availableModels = ref([])
const modelGood = ref('')
const modelEvil = ref('')
const openInfo = ref(null)

onMounted(async () => {
  const res = await fetch('/api/models/enabled')
  const models = await res.json()
  availableModels.value = models.map(m => ({
    value: m.id,
    label: `${m.display_name} (${m.provider_name})`,
  }))
  if (availableModels.value.length > 0) {
    modelGood.value = availableModels.value[0].value
    modelEvil.value = availableModels.value[0].value
  }
})

const gameLength = ref('standard')
const wolf = computed(() => gameType.value === 'werewolf')
const avalon = computed(()=>gameType.value==='avalon')
const bySeat = computed(()=>wolf.value || avalon.value)
const discussionRounds=ref(1)
const includeMordred=ref(false)
const includeOberon=ref(false)
const includeLady=ref(false)
const canMordred=computed(()=>playerCount.value>=7 && (playerCount.value===10 || !includeOberon.value))
const canOberon=computed(()=>playerCount.value>=7 && (playerCount.value===10 || !includeMordred.value))
const variant = ref('standard')
const electMayor = ref(null)
const witchSelf = ref('first')
const intervalMs = ref(0)
const suggestedBudget = computed(() => defaultTokenBudget(playerCount.value))
const customBudget = ref(null)
const tokenBudget = computed({
  get: () => customBudget.value ?? suggestedBudget.value,
  set: value => { customBudget.value = value }
})
const historyRounds = ref(defaultHistoryRounds)
const seatModels = ref([])
const reuse = ref(false)
const chosen = computed(() => seatModels.value.slice(0,playerCount.value))
const ready = computed(() => {
  if (!bySeat.value) return !!modelGood.value && !!modelEvil.value
  if (!Number.isSafeInteger(tokenBudget.value) || tokenBudget.value < 1 ||
      !Number.isInteger(historyRounds.value) || historyRounds.value < 1 || historyRounds.value > 15) return false
  return chosen.value.length === playerCount.value && chosen.value.every(Boolean) &&
    (reuse.value || new Set(chosen.value).size === playerCount.value)
})
const composition = computed(() => {
  const count = new Map()
  const roles=avalon.value ? avalonRoles.lineup(playerCount.value,{includeMordred:includeMordred.value,includeOberon:includeOberon.value}) : lineup(playerCount.value,variant.value)
  const labels=avalon.value ? avalonRoles.roleNames : roleNames
  for (const r of roles) count.set(r,(count.get(r) || 0)+1)
  return [...count].map(([r,n]) => labels[r] + ' × ' + n).join('　')
})
watch(playerCount, () => {
  variant.value='standard'
  if (!canMordred.value) includeMordred.value=false
  if (!canOberon.value) includeOberon.value=false
}, { flush:'sync' })
watch([playerCount,availableModels,reuse,gameType], () => {
  if (!bySeat.value) return
  const ids = availableModels.value.map(m => m.value)
  const used = new Set()
  seatModels.value = Array.from({length:playerCount.value}, (_,i) => {
    const old = seatModels.value[i]
    const canUse = id => ids.includes(id) && (reuse.value || !used.has(id))
    const value = canUse(old) ? old : ids.find(id => !used.has(id)) || (reuse.value ? ids[0] : '') || ''
    used.add(value)
    return value
  })
}, { immediate:true })

function assignSeat(index, id) {
  const previous = seatModels.value.indexOf(id)
  if (!reuse.value && previous !== -1) seatModels.value[previous] = seatModels.value[index]
  seatModels.value[index] = id
}

function seatSettings() {
  if (avalon.value) return {
    tokenBudget:tokenBudget.value, historyRounds:historyRounds.value, playerModels:chosen.value, intervalMs:intervalMs.value,
    discussionRounds:discussionRounds.value, includeLady:includeLady.value, includeMordred:includeMordred.value, includeOberon:includeOberon.value,
  }
  return { tokenBudget:tokenBudget.value, historyRounds:historyRounds.value, playerModels: chosen.value,
    enableDigest:enableDigest.value, enableFactCheck:enableFactCheck.value, variant:variant.value, witchSelf:witchSelf.value,
    electMayor:electMayor.value ?? playerCount.value >= 8, intervalMs:intervalMs.value }
}
const enableDigest = ref(true)
const enableFactCheck = ref(true)
const enableThoughts = ref(GAME_DEFAULTS['werewolf'].enableThoughts)

watch(gameType, (type) => {
  if (type==='avalon') {
    includeLady.value=false
    includeOberon.value=false
    includeMordred.value=false
    discussionRounds.value=1
    customBudget.value=null
    historyRounds.value=5
  }
  const defaults = GAME_DEFAULTS[type] || {}
  playerCount.value = defaults.playerCount ?? 6
  enableThoughts.value = defaults.enableThoughts ?? false
})

const route = useRoute()
watch(() => route.query.game, id => {
  gameType.value = games.some(g => g.id === id) ? id : 'werewolf'
}, { immediate: true })

const minPlayers = computed(() => {
  if (gameType.value === 'undercover') return 4
  if (gameType.value === 'two-rooms') return 6
  return 5
})
const maxPlayers = computed(() => wolf.value ? 12 : 10)

const factionLabels = computed(() => {
  switch (gameType.value) {
    case 'werewolf': return { good: '村民', evil: '狼人' }
    case 'two-rooms': return { good: '蓝队', evil: '红队' }
    case 'undercover': return { good: '平民', evil: '卧底' }
    default: return { good: '自由派', evil: '法西斯' }
  }
})
const starting = ref(false)
const battling = ref(false)
const battleCount = ref(2)
const battleProgress = ref(0)

const WIN_POLICIES = {
  short: { liberal: 3, fascist: 4 },
  medium: { liberal: 4, fascist: 5 },
  standard: { liberal: 5, fascist: 6 },
}

function toggleInfo(id) {
  openInfo.value = openInfo.value === id ? null : id
}

async function launchGame() {
  starting.value = true
  const terms = TERMS_PRESETS[termsKey.value]

  try {
    const response = await fetch('/api/games/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gameType: gameType.value,
        playerCount: playerCount.value,
        ...(!bySeat.value ? { modelGood: modelGood.value, modelEvil: modelEvil.value } : {}),
        enableThoughts: enableThoughts.value,
        ...(gameType.value === 'secret-dictator' ? {
          winPolicies: WIN_POLICIES[gameLength.value],
          terms,
        } : {}),
        ...(bySeat.value ? seatSettings() : {}),
      }),
    })

    if (!response.ok) {
      const err = await response.json().catch(() => ({}))
      alert(err.error || '开局失败')
      return
    }

    const { gameId } = await response.json()
    router.push(`/game/${gameId}`)
  } catch (err) {
    alert(err.message)
  } finally {
    starting.value = false
  }
}

async function launchBattle() {
  battling.value = true
  battleProgress.value = 0

  try {
    const response = await fetch('/api/games/battle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gameType: gameType.value,
        playerCount: playerCount.value,
        ...(!bySeat.value ? { modelA: modelGood.value, modelB: modelEvil.value } : {}),
        count: battleCount.value,
        enableThoughts: enableThoughts.value,
        ...(gameType.value === 'secret-dictator' ? {
          winPolicies: WIN_POLICIES[gameLength.value],
          terms: TERMS_PRESETS[termsKey.value],
        } : {}),
        ...(bySeat.value ? seatSettings() : {}),
      }),
    })

    if (!response.ok) {
      const err = await response.json().catch(() => ({}))
      alert(err.error || '对战启动失败')
      return
    }

    const { gameIds } = await response.json()
    battleProgress.value = gameIds.length
    router.push('/games')
  } catch (err) {
    alert(err.message)
  } finally {
    battling.value = false
  }
}
</script>

<style scoped>
.roster { grid-column:1/-1; display:grid; gap:12px; min-width:0; }
.roster p,.repeat-choice {font-size:14px;color:var(--text2);line-height:1.7}
.roster p:first-child {color:var(--accent);border-block:1px solid var(--border);padding:12px 0}
.roster .battle-warn {color:var(--warning)}
.seat-list {display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(min(225px,100%),1fr))}
.seat-list span {font-family:var(--mono);color:var(--accent)}
.roster h3 {font-size:17px}

.match-setup {
  display: grid;
  grid-template-columns: minmax(0, 1.65fr) minmax(320px, 1fr);
  gap: 22px;
  margin: 24px 4px 32px;
}
.match-setup > section {
  min-width: 0;
  padding: clamp(20px, 2.5vw, 32px);
  margin: 0;
}
.match-setup h2 { font-size: 1.15rem; margin: 0; }
.options-stack {
  max-width: none;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
  align-content: start;
}
.options-stack > :is(h2, .player-count, .thoughts-option, button) { grid-column: 1 / -1; }
.match-setup .form-group { min-width: 0; gap: 9px; }
.match-setup .form-group label { font-size: 14px; }
.match-setup .form-group select { width: 100%; min-width: 0; padding: 11px; }
.match-setup .player-count input { width: 100%; margin: 4px 0; padding: 0; }
.thoughts-option input { vertical-align: middle; margin-right: 5px; }
.match-setup .battle-desc { margin: 10px 0 22px; line-height: 1.7; }
.match-setup .battle-count { flex-wrap: wrap; gap: 8px; }
.match-setup .battle-count > * { min-height: 38px; flex: 1 0 38px; }
.match-setup .count-btn.active { color: var(--bg); }
.match-setup .count-input { min-width: 60px; }
.match-setup .btn-large { justify-self: start; min-height: 46px; }
.match-setup .btn-battle { margin-top: 24px; background: var(--accent) !important; }
.match-setup .battle-warn { margin-top: 14px; }
@media (max-width: 880px) {
  .match-setup { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .match-setup { margin-inline: 0; gap: 16px; }
  .match-setup > section { padding: 18px; }
  .options-stack { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .match-setup .btn-large { width: 100%; }
  .match-setup .count-btn { padding-inline: 6px; }
}

.game-card-wrap {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
}

.info-btn {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg3);
  color: var(--text2);
  font-size: 0.75rem;
  font-weight: 700;
  font-style: italic;
  font-family: Georgia, serif;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s;
  z-index: 2;
}
.info-btn:hover, .info-btn.active {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--bg2);
}

.info-popover {
  position: absolute;
  top: calc(100% + 0.5rem);
  left: 0;
  right: 0;
  background: var(--bg2);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 1rem;
  z-index: 20;
  box-shadow: 0 8px 24px rgba(0,0,0,0.4);
  min-width: 280px;
}

.info-popover h4 {
  font-size: 0.95rem;
  margin-bottom: 0.5rem;
}

.info-close {
  position: absolute;
  top: 0.4rem;
  right: 0.6rem;
  background: none;
  border: none;
  color: var(--text2);
  font-size: 1.2rem;
  cursor: pointer;
}
.info-close:hover { color: var(--text); }

.info-rules {
  font-size: 0.8rem;
  color: var(--text2);
  line-height: 1.5;
  margin-bottom: 0.75rem;
}

.info-tokens {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.8rem;
  padding: 0.4rem 0.6rem;
  background: var(--bg3);
  border-radius: 4px;
}

.info-token-label {
  color: var(--text2);
}

.info-token-val {
  font-family: var(--mono);
  color: var(--accent);
  font-weight: 600;
}

@media (max-width: 640px) {
  .info-popover {
    position: fixed;
    top: auto;
    bottom: 0;
    left: 0;
    right: 0;
    border-radius: 12px 12px 0 0;
    max-height: 60vh;
    overflow-y: auto;
  }
}
</style>
