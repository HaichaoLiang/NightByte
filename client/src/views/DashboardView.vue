<template>
  <div class="dashboard">
    <div class="page-header">
      <h1>对局</h1>
      <div class="header-actions" v-if="!isStatic">
        <button
          v-if="unfinishedCount > 0" :disabled="deleting"
          class="btn-danger btn-small"
          @click="cleanupUnfinished"
        >清理 {{ unfinishedCount }} 未完成对局</button>
        <router-link to="/new" class="btn-primary">新建对局</router-link>
      </div>
    </div>

    <div v-if="loading" class="loading">正在加载对局…</div>
    <div v-else-if="!games.length" class="empty-state">
      <p>暂无对局。</p>
      <router-link to="/new" class="btn-primary">开始第一局</router-link>
    </div>
    <template v-else>
      <!-- Filters -->
      <div class="filters-row">
        <div class="filter-bar">
          <button
            v-for="f in gameTypeFilters"
            :key="f.value"
            class="filter-btn"
            :class="{ active: activeFilter === f.value }"
            @click="activeFilter = f.value"
          >{{ f.label }} ({{ f.count }})</button>

          <div class="model-filter-wrap" @click.stop>
            <button class="filter-btn model-filter-btn" :class="{ active: selectedGoodModels.size > 0 }" @click="goodFilterOpen = !goodFilterOpen; evilFilterOpen = false">
              正方{{ selectedGoodModels.size > 0 ? ` (${selectedGoodModels.size})` : '' }}
            </button>
            <div v-if="goodFilterOpen" class="model-filter-popover">
              <label v-for="m in availableGoodModels" :key="m" class="model-filter-item" @click.prevent="toggleGoodModel(m)">
                <input type="checkbox" :checked="selectedGoodModels.has(m)" tabindex="-1" />
                <span>{{ shortModel(m) }}</span>
              </label>
            </div>
          </div>

          <div class="model-filter-wrap" @click.stop>
            <button class="filter-btn model-filter-btn" :class="{ active: selectedEvilModels.size > 0 }" @click="evilFilterOpen = !evilFilterOpen; goodFilterOpen = false">
              反方{{ selectedEvilModels.size > 0 ? ` (${selectedEvilModels.size})` : '' }}
            </button>
            <div v-if="evilFilterOpen" class="model-filter-popover">
              <label v-for="m in availableEvilModels" :key="m" class="model-filter-item" @click.prevent="toggleEvilModel(m)">
                <input type="checkbox" :checked="selectedEvilModels.has(m)" tabindex="-1" />
                <span>{{ shortModel(m) }}</span>
              </label>
            </div>
          </div>
        </div>

        <div class="filter-right">
          <button v-if="selectedIds.length" class="btn-danger btn-small" :disabled="deleting" @click="removeGames(selectedGames)">
            {{ deleting ? '删除中…' : '删除选中（' + selectedIds.length + '）' }}
          </button>
          <button
            v-if="hasActiveFilters"
            class="filter-btn clear-btn"
            @click="clearAllFilters"
          >清空筛选</button>
          <span class="filter-info">{{ modelFilteredGames.length }} 局</span>
          <button
            v-if="!isStatic && unsavedFilteredCount > 0"
            class="btn-small btn-star-all"
            @click="starAllFiltered"
          >★ 全部收藏 ({{ unsavedFilteredCount }})</button>
        </div>
      </div>

      <div class="pagination-bar" v-if="totalPages > 1">
        <button class="page-btn" :disabled="currentPage <= 1" @click="goToPage(currentPage - 1)">&lt;</button>
        <button
          v-for="p in displayedPages" :key="p"
          class="page-btn" :class="{ active: p === currentPage, ellipsis: p === '...' }"
          :disabled="p === '...'"
          @click="p !== '...' && goToPage(p)"
        >{{ p }}</button>
        <button class="page-btn" :disabled="currentPage >= totalPages" @click="goToPage(currentPage + 1)">&gt;</button>
        <span class="page-info">{{ modelFilteredGames.length }} 局</span>
      </div>

      <div class="table-scroll">
      <table class="games-table">
        <thead>
          <tr>
            <th v-if="!isStatic" class="select-cell">
              <input type="checkbox" aria-label="全选本页未收藏的可删除对局" title="全选本页未收藏的可删除对局"
                :disabled="deleting || !selectable.length" :checked="allSelected"
                :indeterminate="selectedIds.length > 0 && !allSelected"
                @change="selectedIds = $event.target.checked ? selectable.map(g => g.id) : []" />
            </th>
            <th>类型</th>
            <th class="right">正方</th>
            <th></th>
            <th>反方</th>
            <th>玩家</th>
            <th>轮数</th>
            <th>胜方</th>
            <th>日期</th><th>观战</th>
            <th v-if="!isStatic">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="g in paginatedGames"
            :key="g.id"
            class="game-row"
            @click="$router.push(`/game/${g.id}`)"
          >
            <td v-if="!isStatic" class="select-cell" @click.stop>
              <input type="checkbox" v-model="selectedIds" :value="g.id" :aria-label="'选择对局 ' + g.id.slice(0,8)"
                :disabled="deleting || !canSelect(g)" :title="g.saved ? '已收藏的对局只能单独删除' : '选择对局'" />
            </td>
            <td class="type-cell">
              {{ gameTypeLabel(g.game_type) }}
              <span v-if="g.status === 'error'" class="error-badge">错误</span>
            </td>
            <td class="matchup-good-cell">
              <span :class="factionClass(g, 'good')">{{ factionModel(g, 'good') }}</span>
            </td>
            <td class="matchup-vs-cell">对阵</td>
            <td class="matchup-evil-cell">
              <span :class="factionClass(g, 'evil')">{{ factionModel(g, 'evil') }}</span>
            </td>
            <td class="center">{{ g.player_count || g.players?.length || '?' }}</td>
            <td class="center">{{ g.rounds || '?' }}</td>
            <td><strong :class="g.winner && g.winner !== 'draw' ? (isWinnerGood(g) ? 'good-win' : 'evil-win') : ''">{{ winnerLabel(g) }}</strong></td>
            <td class="date-cell">{{ formatDate(g.created_at) }}</td>
            <td><router-link :to="'/game/'+g.id" class="watch-link" @click.stop>{{ g.status==='running' ? '直播' : g.status==='error' ? '记录' : '回放' }} ▶</router-link></td>
            <td v-if="!isStatic" class="action-cell">
              <button
                v-if="g.status === 'finished'"
                class="btn-save-small"
                :class="{ saved: g.saved }"
                @click.stop="toggleSave(g)"
                :title="g.saved ? '取消收藏' : '收藏对局'"
              >{{ g.saved ? '★' : '☆' }}</button>
              <button
                class="btn-delete-small"
                :disabled="deleting || g.status === 'running' || !!g.saveError"
                :title="g.saveError ? '请先重试保存' : g.status === 'running' ? '请先结束比赛' : '删除对局'"
                @click.stop="removeGames([g])"
              >删除</button>
            </td>
          </tr>
        </tbody>
      </table>
      </div>

      <div class="pagination-bar" v-if="totalPages > 1">
        <button class="page-btn" :disabled="currentPage <= 1" @click="goToPage(currentPage - 1)">&lt;</button>
        <button
          v-for="p in displayedPages" :key="'b'+p"
          class="page-btn" :class="{ active: p === currentPage, ellipsis: p === '...' }"
          :disabled="p === '...'"
          @click="p !== '...' && goToPage(p)"
        >{{ p }}</button>
        <button class="page-btn" :disabled="currentPage >= totalPages" @click="goToPage(currentPage + 1)">&gt;</button>
      </div>
    </template>
  </div>
</template>

<script setup>
import { zh } from '../utils/zh'
import { ref, computed, onMounted, watch } from 'vue'
import { useGameDeletion } from '../composables/useGameDeletion'
import { fetchGames, isStatic } from '../composables/useApi'
import { formatDate, shortModel } from '../utils/format'

const STORAGE_KEY = 'arenai-dashboard-filters'

function loadFilters() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    return JSON.parse(raw)
  } catch { return {} }
}

function saveFilters() {
  const data = {
    activeFilter: activeFilter.value,
    goodModels: [...selectedGoodModels.value],
    evilModels: [...selectedEvilModels.value],
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
}

const saved = loadFilters()
const allGames = ref([])
const loading = ref(true)
const activeFilter = ref(saved.activeFilter || 'all')
const selectedGoodModels = ref(new Set(saved.goodModels || []))
const selectedEvilModels = ref(new Set(saved.evilModels || []))
const goodFilterOpen = ref(false)
const evilFilterOpen = ref(false)
const currentPage = ref(1)
const selectedIds = ref([])
const PAGE_SIZE = 100

function toggleGoodModel(m) {
  const s = selectedGoodModels.value
  if (s.has(m)) s.delete(m); else s.add(m)
  selectedGoodModels.value = new Set(s)
  saveFilters()
}
function toggleEvilModel(m) {
  const s = selectedEvilModels.value
  if (s.has(m)) s.delete(m); else s.add(m)
  selectedEvilModels.value = new Set(s)
  saveFilters()
}
function clearAllFilters() {
  activeFilter.value = 'all'
  selectedGoodModels.value = new Set()
  selectedEvilModels.value = new Set()
  saveFilters()
}

// Close popovers on outside click
if (typeof document !== 'undefined') {
  document.addEventListener('click', () => {
    goodFilterOpen.value = false
    evilFilterOpen.value = false
  })
}

const FACTION_LABELS = {
  'secret-dictator': { good: '自由派', evil: '法西斯' },
  'avalon': {good:'善良',evil:'邪恶'},
  'werewolf': { good: '村民', evil: '狼人' },
  'two-rooms': { good: '蓝方', evil: '红方' },
  'undercover': { good: '平民', evil: '卧底' },
}

const WINNER_LABELS = {
  liberal: '自由派获胜',
  fascist: '法西斯获胜',
  villager: '村民获胜',
  avalon:'阿瓦隆', werewolf: '狼人获胜',
  blue: '蓝队获胜',
  red: '红队获胜',
  civilian: '平民获胜',
  undercover: '卧底获胜',
  draw: '平局',
}

const GAME_TYPE_LABELS = {
  'secret-dictator': '秘密独裁者',
  'avalon': '阿瓦隆', 'werewolf': '狼人杀',
  'two-rooms': '两室一弹',
  'undercover': '谁是卧底',
}

function gameTypeLabel(type) {
  return GAME_TYPE_LABELS[type] || type || '秘密独裁者'
}

function getModels(g) {
  const players = g.players || []
  const goodParties = ['good','liberal', 'villager', 'blue', 'civilian']
  const evilParties = ['evil','fascist', 'werewolf', 'red', 'undercover']

  const side = (parties, fallback) => {
    const ids = players.filter(p => parties.includes(p.party || p.team) && p.model).map(p => p.model)
    return [...new Set(ids.length ? ids : [fallback].filter(Boolean))]
  }
  const goodModel = side(goodParties, g.model_good || g.model_liberal || g.model)
  const evilModel = side(evilParties, g.model_evil || g.model_fascist || g.model)
  return { goodModel, evilModel }
}

function winnerLabel(g) {
  if (g.game_type==='avalon' && ['good','evil'].includes(g.winner)) return FACTION_LABELS.avalon[g.winner]
  return g.winner ? zh(g.winner) : zh(g.status)
}

function isWinnerGood(g) {
  return ['good','liberal', 'villager', 'blue', 'civilian'].includes(g.winner)
}

function factionClass(g, side) {
  if (!g.winner || g.winner === 'draw') return `matchup-${side}`
  const won = (side === 'good' && isWinnerGood(g)) || (side === 'evil' && !isWinnerGood(g))
  return `matchup-${side}${won ? ' matchup-winner' : ' matchup-loser'}`
}

function factionModel(g, side) {
  const { goodModel, evilModel } = getModels(g)
  return (side === 'good' ? goodModel : evilModel).map(id => shortModel(id)).join('、')
}

// --- Filters ---

const gameTypeFilters = computed(() => {
  const counts = { all: allGames.value.length }
  for (const g of allGames.value) {
    const t = g.game_type || 'secret-dictator'
    counts[t] = (counts[t] || 0) + 1
  }
  const filters = [{ value: 'all', label: '全部', count: counts.all }]
  for (const [type, label] of Object.entries(GAME_TYPE_LABELS)) {
    if (counts[type]) filters.push({ value: type, label, count: counts[type] })
  }
  return filters
})

const typeFilteredGames = computed(() => {
  if (activeFilter.value === 'all') return allGames.value
  return allGames.value.filter(g => (g.game_type || 'secret-dictator') === activeFilter.value)
})

// Available models for filters (based on type-filtered games)
const availableGoodModels = computed(() => {
  const models = new Set()
  for (const g of typeFilteredGames.value) {
    const { goodModel } = getModels(g)
    for (const id of goodModel) models.add(id)
  }
  return [...models].sort()
})

const availableEvilModels = computed(() => {
  const models = new Set()
  for (const g of typeFilteredGames.value) {
    const { evilModel } = getModels(g)
    for (const id of evilModel) models.add(id)
  }
  return [...models].sort()
})

const modelFilteredGames = computed(() => {
  let games = typeFilteredGames.value
  if (selectedGoodModels.value.size > 0) {
    games = games.filter(g => {
      const { goodModel } = getModels(g)
      return goodModel.some(id => selectedGoodModels.value.has(id))
    })
  }
  if (selectedEvilModels.value.size > 0) {
    games = games.filter(g => {
      const { evilModel } = getModels(g)
      return evilModel.some(id => selectedEvilModels.value.has(id))
    })
  }
  return games
})

const totalPages = computed(() => Math.ceil(modelFilteredGames.value.length / PAGE_SIZE))

const paginatedGames = computed(() => {
  const start = (currentPage.value - 1) * PAGE_SIZE
  return modelFilteredGames.value.slice(start, start + PAGE_SIZE)
})

const displayedPages = computed(() => {
  const total = totalPages.value
  const current = currentPage.value
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages = [1]
  if (current > 3) pages.push('...')
  for (let i = Math.max(2, current - 1); i <= Math.min(total - 1, current + 1); i++) pages.push(i)
  if (current < total - 2) pages.push('...')
  pages.push(total)
  return pages
})

function goToPage(p) {
  currentPage.value = Math.max(1, Math.min(p, totalPages.value))
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

// Reset page when any filter changes, persist filters
watch([activeFilter, selectedGoodModels, selectedEvilModels], () => {
  selectedIds.value = []
  currentPage.value = 1
  saveFilters()
})

const games = allGames

const unfinishedCount = computed(() =>
  allGames.value.filter(g => g.status !== 'finished').length
)

const hasActiveFilters = computed(() =>
  activeFilter.value !== 'all' || selectedGoodModels.value.size > 0 || selectedEvilModels.value.size > 0
)

const unsavedFilteredCount = computed(() =>
  modelFilteredGames.value.filter(g => g.status === 'finished' && !g.saved).length
)

// --- Actions ---

async function toggleSave(g) {
  try {
    const res = await fetch(`/api/games/${g.id}/save`, { method: 'PUT' })
    if (res.ok) {
      const { saved } = await res.json()
      g.saved = saved
    }
  } catch {}
}

async function starAllFiltered() {
  const ids = modelFilteredGames.value
    .filter(g => g.status === 'finished' && !g.saved)
    .map(g => g.id)
  if (!ids.length) return
  try {
    const res = await fetch('/api/games/bulk-save', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    })
    if (res.ok) {
      const { count } = await res.json()
      // Update local state
      for (const g of allGames.value) {
        if (ids.includes(g.id)) g.saved = 1
      }
    }
  } catch {}
}

const { deleting, deleteGames } = useGameDeletion()
const canSelect = g => !g.saved && !g.saveError && g.status !== 'running'
const selectable = computed(() => paginatedGames.value.filter(canSelect))
const selectedGames = computed(() => selectable.value.filter(g => selectedIds.value.includes(g.id)))
const allSelected = computed(() => selectable.value.length > 0 && selectedGames.value.length === selectable.value.length)

// Keep the selection confined to the visible page, including after starring a game.
watch(selectable, rows => {
  const ids = new Set(rows.map(g => g.id))
  selectedIds.value = selectedIds.value.filter(id => ids.has(id))
})
watch(currentPage, () => { selectedIds.value = [] })
watch(totalPages, pages => { currentPage.value = Math.min(currentPage.value, Math.max(1, pages)) })

async function removeGames(rows) {
  if (!await deleteGames(rows)) return
  const removed = new Set(rows.map(g => g.id))
  allGames.value = allGames.value.filter(g => !removed.has(g.id))
}

async function cleanupUnfinished() {
  const count = unfinishedCount.value
  if (!confirm(`确认删除 ${count} 局未完成的对局吗？`)) return
  try {
    const res = await fetch('/api/games?status=unfinished', { method: 'DELETE' })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      alert(err.error || '清理失败')
      return
    }
    allGames.value = allGames.value.filter(g => g.status === 'finished')
  } catch (e) {
    alert(e.message)
  }
}

onMounted(async () => {
  try {
    allGames.value = await fetchGames(500)
  } catch {}
  loading.value = false
})
</script>

<style>
.filters-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.75rem;
  gap: 1rem;
}
.filter-bar {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}
.filter-btn {
  padding: 0.4rem 0.8rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 0.85rem;
}
.filter-btn.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}

.filter-right {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
.clear-btn {
  font-size: 0.75rem;
  padding: 0.3rem 0.6rem;
  opacity: 0.7;
}
.clear-btn:hover {
  opacity: 1;
}

.model-filter-wrap {
  position: relative;
}
.model-filter-btn {
  font-size: 0.78rem;
}
.model-filter-popover {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 50;
  margin-top: 0.3rem;
  background: var(--bg, #1a1a2e);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.5rem;
  min-width: 180px;
  box-shadow: 0 4px 16px rgba(0,0,0,0.3);
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
.model-filter-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.5rem;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.82rem;
  color: var(--text);
  user-select: none;
}
.model-filter-item:hover {
  background: var(--bg-secondary);
}
.model-filter-item input[type="checkbox"] {
  accent-color: var(--accent);
  pointer-events: none;
}
.btn-star-all {
  background: rgba(232, 164, 58, 0.15);
  border: 1px solid rgba(232, 164, 58, 0.4);
  color: #e8a43a;
  cursor: pointer;
  border-radius: 4px;
  font-weight: 600;
  transition: all 0.15s;
}
.btn-star-all:hover {
  background: rgba(232, 164, 58, 0.3);
}
.filter-info {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.games-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
}
.games-table th {
  text-align: left;
  padding: 0.6rem 0.8rem;
  border-bottom: 2px solid var(--border);
  color: var(--text-secondary);
  font-weight: 600;
  font-size: 0.8rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.games-table td {
  padding: 0.6rem 0.8rem;
  border-bottom: 1px solid var(--border);
}
.game-row {
  cursor: pointer;
  transition: background 0.15s;
}
.game-row:hover {
  background: var(--bg-secondary);
}
.center { text-align: center; }
.tokens-cell { font-family: monospace; font-size: 0.8rem; text-align: right; }
.date-cell { color: var(--text-secondary); font-size: 0.85rem; white-space: nowrap; }
.type-cell { font-size: 0.85rem; }

.matchup-good-cell {
  text-align: right;
  font-size: 0.85rem;
  font-weight: 500;
  white-space: nowrap;
}
.matchup-evil-cell {
  text-align: left;
  font-size: 0.85rem;
  font-weight: 500;
  white-space: nowrap;
}
.matchup-vs-cell {
  text-align: center;
  color: var(--text2);
  font-size: 0.75rem;
  padding: 0 0.2rem !important;
  width: 1.5rem;
}
.matchup-good, .matchup-evil {
  display: inline-block;
  padding: 0.15rem 0.5rem;
  border-radius: 3px;
  font-size: 0.8rem;
}
.matchup-good { color: var(--liberal); }
.matchup-evil { color: var(--fascist); }
.matchup-winner.matchup-good { background: rgba(59, 130, 246, 0.15); font-weight: 700; }
.matchup-winner.matchup-evil { background: rgba(239, 68, 68, 0.15); font-weight: 700; }
.matchup-loser { opacity: 0.5; }

.header-actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.btn-small {
  font-size: 0.8rem;
  padding: 0.3rem 0.6rem;
}

.select-cell { width: 1%; text-align:center; }
.select-cell input { width:16px; height:16px; cursor:pointer; accent-color:var(--accent); }
.btn-delete-small {
  background: transparent;
  color: #ff8585;
  border: 1px solid transparent;
  padding: 0.3rem 0.5rem;
  cursor: pointer;
  font-size: 0.82rem;
}
.btn-delete-small:hover:not(:disabled) {
  border-color: var(--danger);
  background: rgba(239,68,68,.1);
}
.btn-delete-small:disabled, .select-cell input:disabled { opacity:.35; cursor:not-allowed; }

.btn-save-small {
  background: transparent;
  border: none;
  color: var(--text2);
  cursor: pointer;
  font-size: 1rem;
  padding: 0.1rem 0.3rem;
  opacity: 0.4;
  transition: opacity 0.15s, color 0.15s;
}
.btn-save-small.saved { opacity: 1; color: #e8a43a; }
.btn-save-small:hover { opacity: 1; color: #e8a43a; }

.action-cell {
  width: 90px;
  text-align: right;
  white-space: nowrap;
}
.action-cell button + button {
  margin-left: 0.3rem;
}

.pagination-bar {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  margin: 0.75rem 0;
}
.page-btn {
  min-width: 2rem;
  padding: 0.3rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 0.85rem;
  transition: all 0.15s;
}
.page-btn:hover:not(:disabled):not(.ellipsis) {
  border-color: var(--accent);
  color: var(--text);
}
.page-btn.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}
.page-btn:disabled {
  opacity: 0.3;
  cursor: default;
}
.page-btn.ellipsis {
  border: none;
  background: none;
  cursor: default;
}
.page-info {
  margin-left: 0.5rem;
  color: var(--text-secondary);
  font-size: 0.8rem;
}

.error-badge {
  display: inline-block;
  margin-left: 0.4rem;
  padding: 0.1rem 0.4rem;
  border-radius: 3px;
  background: rgba(239, 68, 68, 0.2);
  color: #ef4444;
  font-size: 0.65rem;
  font-weight: 700;
  letter-spacing: 0.05em;
  vertical-align: middle;
}

tr:has(.error-badge) {
  opacity: 0.5;
}
</style>
