<template>
  <div class="status-bar" :class="`status-${state.status}`">
    <div class="status-items">
      <div class="status-item">
        <span class="status-label">状态</span>
        <span class="status-value" :class="`status-${state.status}`">{{ statusText }}</span>
      </div>
      <div class="status-item">
        <span class="status-label">轮次</span>
        <span class="status-value">{{ state.round }}</span>
      </div>
      <!-- Secret Dictator stats -->
      <template v-if="state.gameType === 'secret-dictator' || (!state.gameType && state.liberalPolicies !== undefined)">
        <div class="status-item">
          <span class="status-label">自由派</span>
          <span class="status-value good">{{ state.liberalPolicies }}/{{ state.liberalTarget || 5 }}</span>
        </div>
        <div class="status-item">
          <span class="status-label">法西斯</span>
          <span class="status-value evil">{{ state.fascistPolicies }}/{{ state.fascistTarget || 6 }}</span>
        </div>
        <div class="status-item">
          <span class="status-label">选举</span>
          <span class="status-value">{{ state.electionTracker }}/3</span>
        </div>
      </template>
      <template v-else-if="state.gameType === 'avalon'">
        <div class="status-item">全员表决 · 过半通过</div>
      </template>
      <!-- Werewolf stats -->
      <template v-else-if="state.gameType === 'werewolf'">
        <div class="status-item">
          <span class="status-label">存活</span>
          <span class="status-value">{{ state.aliveTotal || '?' }}</span>
        </div>
        <div class="status-item">
          <span class="status-label">狼人</span>
          <span class="status-value evil">{{ state.aliveWolves }}<template v-if="state.totalWolves">/{{ state.totalWolves }}</template></span>
        </div>
        <div class="status-item">
          <span class="status-label">好人</span>
          <span class="status-value good">{{ state.aliveVillagers }}<template v-if="state.totalVillagers">/{{ state.totalVillagers }}</template></span>
        </div>
      </template>
      <!-- Two Rooms stats -->
      <template v-else-if="state.gameType === 'two-rooms'">
        <div class="status-item">
          <span class="status-label">甲房</span>
          <span class="status-value">{{ state.roomACount || '?' }}</span>
        </div>
        <div class="status-item">
          <span class="status-label">乙房</span>
          <span class="status-value">{{ state.roomBCount || '?' }}</span>
        </div>
      </template>
      <div class="status-item">
        <span class="status-label">Token</span>
        <span class="status-value">{{ formatTokens(effectiveInput) }} / {{ formatTokens(state.tokensOutput) }}</span>
        <span v-if="cacheSavings > 0" class="status-sub">{{ cacheSavings }}% 缓存节省</span>
      </div>
      <div class="status-item">
        <span class="status-label">接口调用</span>
        <span class="status-value">{{ state.apiCalls }}</span>
      </div>
    </div>
    <div v-if="matchup" class="status-matchup-block">
      <div class="status-matchup-row">
        <span class="matchup-faction matchup-good">{{ matchup.goodLabel }}</span>
        <span class="matchup-vs">对阵</span>
        <span class="matchup-faction matchup-evil">{{ matchup.evilLabel }}</span>
      </div>
      <div class="status-matchup-models">
        <span class="matchup-model-tag matchup-good">{{ matchup.goodModel }}</span>
        <span class="matchup-vs">对阵</span>
        <span class="matchup-model-tag matchup-evil">{{ matchup.evilModel }}</span>
      </div>
    </div>
    <div v-if="state.status === 'finished'" class="status-result">
      <span :class="isGoodWinner ? 'good' : 'evil'">
        {{ winnerLabel }}
      </span>
    </div>
    <div v-if="state.status === 'error'" class="status-error">
      {{ state.errorMessage }}
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { formatTokens, shortModel } from '../utils/format'

const props = defineProps({
  state: { type: Object, required: true },
})

const totalSent = computed(() => {
  const s = props.state
  return (s.tokensInput || 0) + (s.tokensCacheRead || 0) + (s.tokensCacheWrite || 0)
})

const effectiveInput = computed(() => {
  const s = props.state
  const fullPrice = s.tokensInput || 0
  const cacheRead = s.tokensCacheRead || 0
  const cacheWrite = s.tokensCacheWrite || 0
  return Math.round(fullPrice + cacheRead * 0.1 + cacheWrite * 1.25)
})

const cacheSavings = computed(() => {
  const s = props.state
  const totalSent = s.tokensTotalSent || (s.tokensInput + (s.tokensCacheRead || 0) + (s.tokensCacheWrite || 0))
  if (totalSent === 0) return 0
  const effective = effectiveInput.value
  const savings = Math.round((1 - effective / totalSent) * 100)
  return savings > 0 ? savings : 0
})

const statusText = computed(() => {
  const labels = {
    idle: '就绪',
    connecting: '启动中…',
    running: '进行中',
    paused: '已暂停',
    finished: '已结束',
    error: '错误',
  }
  return labels[props.state.status] || props.state.status
})

const WINNER_LABELS = {
  liberal: '自由派获胜', fascist: '法西斯获胜',
  good:'善良获胜', evil:'邪恶获胜', villager: '村民获胜', werewolf: '狼人获胜',
  blue: '蓝队获胜', red: '红队获胜',
  civilian: '平民获胜', undercover: '卧底获胜',
  draw: '平局',
}

const isGoodWinner = computed(() =>
  ['good','liberal', 'villager', 'blue', 'civilian'].includes(props.state.winner)
)

const winnerLabel = computed(() =>
  WINNER_LABELS[props.state.winner] || props.state.winner?.toUpperCase() || ''
)

const FACTION_LABELS = {
  'secret-dictator': { good: '自由派', evil: '法西斯' },
  'avalon': {good:'善良',evil:'邪恶'},
  'werewolf': { good: '村民', evil: '狼人' },
  'two-rooms': { good: '蓝方', evil: '红方' },
  'undercover': { good: '平民', evil: '卧底' },
}

const matchup = computed(() => {
  const s = props.state
  if (!s.players?.length && !s.goodModel) return null
  const type = s.gameType || 'secret-dictator'
  const labels = FACTION_LABELS[type] || FACTION_LABELS['secret-dictator']

  let goodModel = s.goodModel
  let evilModel = s.evilModel

  if (!goodModel && s.players?.length) {
    const goodParties = ['good','liberal', 'villager', 'blue', 'civilian']
    const evilParties = ['evil','fascist', 'werewolf', 'red', 'undercover']
    for (const p of s.players) {
      if (goodParties.includes(p.party || p.team) && !goodModel) goodModel = p.model
      if (evilParties.includes(p.party || p.team) && !evilModel) evilModel = p.model
    }
  }

  if (!goodModel && !evilModel) return null

  return {
    goodLabel: labels.good,
    evilLabel: labels.evil,
    goodModel: shortModel(goodModel || '?'),
    evilModel: shortModel(evilModel || '?'),
  }
})
</script>
