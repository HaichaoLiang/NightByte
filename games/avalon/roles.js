export const roleNames = {
  merlin:'梅林', percival:'派西维尔', loyal:'忠臣', assassin:'刺客',
  morgana:'莫甘娜', minion:'爪牙', mordred:'莫德雷德', oberon:'奥伯伦',
}
export const party = role => ['merlin','percival','loyal'].includes(role) ? 'good' : 'evil'

const sizes = {
  5:[2,3,2,3,3], 6:[2,3,4,3,4], 7:[2,3,3,4,4],
  8:[3,4,4,5,5], 9:[3,4,4,5,5], 10:[3,4,4,5,5],
}
export function questSizes(count) {
  if (!Number.isInteger(count) || count<5 || count>10) throw new Error('阿瓦隆人数必须为 5–10 的整数')
  return [...sizes[count]]
}
// Quest indices are zero-based. Game rounds and seat numbers shown to players start at 1.
export function failsRequired(count,index) {
  return count>=7 && index===3 ? 2 : 1
}
export function lineup(count,{includeMordred=false,includeOberon=false}={}) {
  questSizes(count)
  if (typeof includeMordred!=='boolean' || typeof includeOberon!=='boolean') throw new Error('可选角色开关必须为布尔值')
  if (includeOberon && count<7) throw new Error('奥伯伦仅限 7 人及以上；5–6 人局无爪牙可替换')
  const evil = count===10 ? 4 : count>=7 ? 3 : 2
  const extra = [...(includeMordred?['mordred']:[]), ...(includeOberon?['oberon']:[])]
  if (includeMordred && evil===2) throw new Error('莫德雷德仅限 7 人及以上；5–6 人局无爪牙可替换')
  if (extra.length>evil-2) throw new Error('爪牙名额不足，7–9 人只能选一位，莫德雷德与奥伯伦仅 10 人局可同时开启')
  return ['merlin','percival',...Array(count-evil-2).fill('loyal'),
    'assassin','morgana',...extra,...Array(evil-2-extra.length).fill('minion')]
}

export function vision(players,i) {
  const role=players[i].role
  const sees = p => {
    if (role==='merlin') return p.party==='evil' && p.role!=='mordred'
    if (role==='percival') return ['merlin','morgana'].includes(p.role)
    return party(role)==='evil' && role!=='oberon' && p.party==='evil' && p.role!=='oberon'
  }
  // Seat order only: the first of Percival's two candidates must not always be Merlin.
  return players.flatMap((p,j)=>j!==i && sees(p) ? [j+1] : [])
}
