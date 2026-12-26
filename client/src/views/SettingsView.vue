<template>
  <div class="settings-view">
    <h1>设置</h1>
    <p class="settings-desc">配置接口密钥，选择开局可用的模型。</p>

    <form class="provider-card model-add" @submit.prevent="addModel">
      <h2>添加模型</h2>
      <select v-model="draft.provider" aria-label="服务商" required>
        <option value="" disabled>选择服务商</option>
        <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.name }}</option>
        <option value="+">新建兼容 OpenAI 的服务商</option>
      </select>
      <template v-if="draft.provider === '+'">
        <input v-model.trim="draft.id" placeholder="服务商代号（小写英文、数字、短横线）" pattern="[a-z0-9_-]{1,33}" required />
        <input v-model.trim="draft.url" placeholder="接口根地址，例如 https://example.com/v1" type="url" required />
      </template>
      <input v-model.trim="draft.model" placeholder="模型 ID，例如组织名/模型名" required />
      <input v-model.trim="draft.label" placeholder="显示名称（可选）" />
      <p v-if="draft.provider === '+'">接口根地址应包含版本路径，系统会追加 /chat/completions。保存后请在新服务商下填写密钥。</p>
      <button class="btn-primary" :disabled="saving">添加模型</button>
      <p role="status">{{ feedback }}</p>
    </form>
    <div v-if="loading" class="loading">正在加载服务商…</div>

    <p class="test-note">点击「测试」会向对应模型发送一次简短请求，可能消耗 API 额度。未配置密钥时，请先保存服务商密钥。</p>
    <div v-for="provider in providers" :key="provider.id" class="provider-card">
      <div class="provider-header">
        <div class="provider-name">
          <span class="provider-enabled" :class="{ active: provider.enabled }" @click="toggleProvider(provider)">
            {{ provider.enabled ? '已开启' : '已关闭' }}
          </span>
          {{ provider.name }}
        </div>
        <span class="provider-status" :class="provider.has_key ? 'configured' : 'missing'">
          {{ provider.has_key ? '已配置' : '未配置' }}
        </span>
      </div>

      <label v-if="provider.id === 'moonshot'" class="provider-key">
        接口地区
        <select :value="provider.base_url || 'https://api.moonshot.cn/v1'" @change="changeRegion(provider, $event.target.value)">
          <option value="https://api.moonshot.cn/v1">国内站 · api.moonshot.cn</option>
          <option value="https://api.moonshot.ai/v1">国际站 · api.moonshot.ai</option>
          <option v-if="provider.base_url && !['https://api.moonshot.cn/v1','https://api.moonshot.ai/v1'].includes(provider.base_url)"
            :value="provider.base_url">自定义地址</option>
        </select>
      </label>
      <div class="provider-key">
        <input
          type="password"
          placeholder="接口密钥或授权 Token"
          v-model="keyInputs[provider.id]"
          @keyup.enter="saveKey(provider)"
        />
        <button class="btn-small" @click="saveKey(provider)" :disabled="!keyInputs[provider.id]">保存密钥</button>
      </div>

      <div class="model-list">
        <div v-for="model in provider.models" :key="model.id" class="model-check">
          <div class="model-row">
            <label class="model-toggle">
              <input type="checkbox" :checked="model.enabled" @change="toggleModel(model)" />
              <span class="model-name">{{ model.display_name }}</span>
              <span class="model-id">{{ model.model_id }}</span>
            </label>
            <button
              class="btn-test"
              :aria-label="'测试 ' + model.display_name"
              :class="{ testing: testStates[model.model_id]?.loading }"
              :disabled="removing.has(model.id) || testStates[model.model_id]?.loading"
              @click="testModel(model)"
            >
              {{ testStates[model.model_id]?.loading ? '测试中…' : '测试' }}
            </button>
            <button type="button" class="btn-test remove-model"
              :aria-label="'删除 ' + model.display_name"
              :disabled="removing.has(model.id) || testStates[model.model_id]?.loading"
              @click="removeModel(provider, model)">
              {{ removing.has(model.id) ? '删除中…' : '删除' }}
            </button>
          </div>

          <div v-if="testStates[model.model_id]?.result" role="status" class="test-result" :class="testStates[model.model_id].result.ok ? 'test-ok' : 'test-fail'">
            <div class="test-q" v-if="testStates[model.model_id].result.question">提问：{{ testStates[model.model_id].result.question }}</div>
            <div v-if="testStates[model.model_id].result.ok" class="test-a">连接成功 · 回答：{{ testStates[model.model_id].result.answer }}</div>
            <div v-else class="test-err">错误: {{ testStates[model.model_id].result.error }}</div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue'

const providers = ref([])
const draft = reactive({ provider: '', id: '', model: '', label: '', url: '' })
const saving = ref(false)
const feedback = ref('')
async function addModel() {
  saving.value = true
  try {
    const provider = draft.provider === '+' ? 'custom-' + draft.id : draft.provider
    if (draft.provider === '+' && providers.value.some(p => p.id === provider)) {
      throw new Error('服务商代号已存在，请选择已有服务商或更换代号。')
    }
    const response = await fetch('/api/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...draft, provider }),
    })
    if (!response.ok) throw new Error((await response.json()).error)
    feedback.value = draft.model + ' 已添加，请在服务商下配置密钥并测试。'
    Object.assign(draft, { provider, model: '', label: '', url: '', id: '' })
    await loadProviders()
  } catch (error) {
    feedback.value = error.message
  } finally {
    saving.value = false
  }
}
const loading = ref(true)
const keyInputs = ref({})
const testStates = reactive({})

async function loadProviders() {
  loading.value = true
  const res = await fetch('/api/providers')
  providers.value = await res.json()
  loading.value = false
}

async function changeRegion(provider, url) {
  const res = await fetch('/api/providers/moonshot', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base_url: url }),
  })
  if (!res.ok) alert('接口地区保存失败，请重试。')
  for (const m of provider.models) delete testStates[m.model_id]
  await loadProviders()
}

async function saveKey(provider) {
  const key = keyInputs.value[provider.id]
  if (!key) return
  await fetch(`/api/providers/${provider.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: key }),
  })
  for (const m of provider.models) delete testStates[m.model_id]
  keyInputs.value[provider.id] = ''
  await loadProviders()
}

async function toggleProvider(provider) {
  await fetch(`/api/providers/${provider.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !provider.enabled }),
  })
  await loadProviders()
}

async function toggleModel(model) {
  await fetch(`/api/models/${encodeURIComponent(model.id)}/toggle`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !model.enabled }),
  })
  await loadProviders()
}

const removing = reactive(new Set())
async function removeModel(provider, model) {
  if (removing.has(model.id)) return
  removing.add(model.id)
  try {
    const res = await fetch('/api/models/' + encodeURIComponent(model.id), { method: 'DELETE' })
    if (!res.ok && res.status !== 404) throw new Error((await res.json()).error || '删除失败')
    provider.models = provider.models.filter(m => m.id !== model.id)
    delete testStates[model.model_id]
  } catch (err) {
    testStates[model.model_id] = { loading: false, result: { ok: false, error: err.message } }
  } finally {
    removing.delete(model.id)
  }
}

async function testModel(model) {
  testStates[model.model_id] = { loading: true, result: null }
  try {
    const res = await fetch('/api/models/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId: model.model_id }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || '测试请求失败')
    testStates[model.model_id] = { loading: false, result: data }
  } catch (err) {
    testStates[model.model_id] = { loading: false, result: { ok: false, error: err.message } }
  }
}

onMounted(loadProviders)
</script>

<style scoped>
.test-note { margin-block: 16px; color: var(--text2); font-size: 14px; }
.model-check { min-width: 0; padding-block: 6px; }
.model-check .model-toggle { flex: 1; flex-wrap: wrap; min-width: 0; overflow-wrap: anywhere; }
.model-check .btn-test { flex-shrink: 0; min-height: 34px; padding: 4px 14px; color: var(--accent); }
.model-check .remove-model { color: #ff9696; border-color: #66343b; }
.model-check .remove-model:hover:enabled { background: #491f28; border-color: #ff9696; }
.model-check .test-result { margin: 6px 0; overflow-wrap: anywhere; }

.model-add { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr)); }
.model-add h2,.model-add p {grid-column:1/-1}
.model-add input,.model-add select {background:#161b2b;color:#eee;border:1px solid #525977;padding:12px;border-radius:8px;min-width:0}
</style>
