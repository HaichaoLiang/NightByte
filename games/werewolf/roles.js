export const roleNames = {
  werewolf: '狼人', wolf_king: '狼王', seer: '预言家', witch: '女巫',
  hunter: '猎人', guard: '守卫', villager: '平民',
}

export function lineup(count, variant = 'standard') {
  if (!Number.isInteger(count) || count < 5 || count > 12) throw new Error('狼人杀仅支持 5–12 人')
  if (variant !== 'standard' && !(count === 9 && variant === 'guard') && !(count === 12 && variant === 'king')) {
    throw new Error('该变体与人数不符')
  }
  const wolves = count === 5 ? 1 : count <= 7 ? 2 : count <= 10 ? 3 : 4
  const roles = Array(wolves).fill('werewolf')
  if (variant === 'king') roles[0] = 'wolf_king'
  roles.push('seer', 'witch')
  if (count >= 7) roles.push('hunter')
  if (count >= 10 || variant === 'guard') roles.push('guard')
  while (roles.length < count) roles.push('villager')
  return roles
}
