<template>
  <div class="elo-view">
    <h1>等级分排名</h1>
    <div v-if="loading" class="loading">正在加载排名…</div>
    <div v-else-if="!elo?.overall?.length" class="empty-state">
      <p>暂无排名，完成对局后即可查看。</p>
    </div>
    <template v-else>
      <div class="elo-tabs">
        <button
          class="elo-tab"
          :class="{ active: activeTab === 'all' }"
          @click="activeTab = 'all'"
        >全部游戏</button>
        <button
          v-for="gt in elo.gameTypes"
          :key="gt"
          class="elo-tab"
          :class="{ active: activeTab === gt }"
          @click="activeTab = gt"
        >{{ gameTypeLabel(gt) }}</button>
      </div>

      <div class="stats-grid" v-if="currentData">
        <div class="stat-card wide-card">
          <h3>综合</h3>
          <EloTable :rows="currentData.overall" />
        </div>

        <div v-if="currentData.good?.length" class="stat-card">
          <h3>正方阵营</h3>
          <EloTable :rows="currentData.good" />
        </div>

        <div v-if="currentData.evil?.length" class="stat-card">
          <h3>反方阵营</h3>
          <EloTable :rows="currentData.evil" />
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import EloTable from '../components/EloTable.vue'

const GAME_TYPE_LABELS = {
  'secret-dictator': '秘密独裁者',
  'avalon': '阿瓦隆', 'werewolf': '狼人杀',
  'two-rooms': '两室一弹',
  'undercover': '谁是卧底',
}

const elo = ref(null)
const loading = ref(true)
const activeTab = ref('all')

function gameTypeLabel(type) {
  return GAME_TYPE_LABELS[type] || type
}

const currentData = computed(() => {
  if (!elo.value) return null
  if (activeTab.value === 'all') {
    return {
      overall: elo.value.overall,
      good: elo.value.byRole?.good,
      evil: elo.value.byRole?.evil,
    }
  }
  return elo.value.byGame?.[activeTab.value] || null
})

onMounted(async () => {
  try {
    const res = await fetch('/api/elo')
    elo.value = await res.json()
  } catch {}
  loading.value = false
})
</script>

<!-- styles in style.css -->
