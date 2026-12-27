import { ref } from 'vue'

export function useGameDeletion() {
  const deleting = ref(false)

  async function deleteGames(games) {
    if (deleting.value || !games.length) return false
    const ids = games.map(g => g.id)
    const saved = games.filter(g => g.saved).length
    const label = ids.length === 1 ? '对局 ' + ids[0].slice(0, 8) : '选中的 ' + ids.length + ' 局'
    const warning = saved ? '其中有 ' + saved + ' 局已收藏。' : ''
    if (!confirm('确认删除' + label + '？' + warning + '回放和会话将一并删除，无法恢复。')) return false

    deleting.value = true
    try {
      const response = ids.length === 1
        ? await fetch('/api/games/' + encodeURIComponent(ids[0]), { method:'DELETE' })
        : await fetch('/api/games/bulk-delete', {
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({ids}),
          })
      const result = await response.json()
      if (!response.ok || result.deleted !== ids.length) throw new Error(result.error || '删除失败，请刷新对局列表。')
      return true
    } catch (err) {
      alert(err.message)
      return false
    } finally {
      deleting.value = false
    }
  }

  return { deleting, deleteGames }
}
