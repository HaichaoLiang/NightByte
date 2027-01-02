<template>
  <div v-if="content !== null" class="live-event" :class="eventClass">
    <component :is="'div'" v-html="content" />
  </div>
</template>

<script setup>
import { consistencyLabels } from '../utils/wolfRecording'
import { monologue, neutralNote } from '../../../games/werewolf/monologue.js'
import { zh } from '../utils/zh'
import { computed } from 'vue'

const ROLE_ICONS = {
  seer: '\uD83D\uDD2E',    // crystal ball
  witch: '\uD83E\uDDD9\u200D\u2640\uFE0F', // 🧙‍♀️
  president: '\uD83C\uDFDB\uFE0F',  // classical building
  bomber: '\uD83D\uDCA3',   // bomb
}

const props = defineProps({
  gameType: String,
  event: { type: Object, required: true },
  playerRoles: { type: Object, default: () => ({}) },
})

function esc(s) {
  if (!s) return ''
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Strip markdown formatting from LLM output (bold, italic, headers, orphan asterisks)
function strip(s) {
  if (!s) return ''
  return esc(s)
    .replace(/\*{3}(.+?)\*{3}/g, '$1')  // ***bold+italic***
    .replace(/\*\*(.+?)\*\*/g, '$1')    // **bold**
    .replace(/\*(.+?)\*/g, '$1')         // *italic*
    .replace(/__(.+?)__/g, '$1')         // __bold__
    .replace(/_(.+?)_/g, '$1')           // _italic_
    .replace(/^#{1,6}\s+/gm, '')         // # headers
    .replace(/(^|:\s*)\*{1,3}\s+/gm, '$1') // orphan ** after line start or colon
    .replace(/\s*\*{1,3}$/gm, '')        // orphan ** at line end
    .trim()
}

// Colorize a player name based on their role
function pname(name) {
  if (!name) return ''
  const info = props.playerRoles[name]
  if (!info) return `<strong>${esc(name)}</strong>`
  const party = info.party || info.team
  const cls = (party === 'werewolf' || party === 'fascist' || party === 'red' || party === 'undercover') ? 'player-evil' : 'player-good'
  const icon = ROLE_ICONS[info.role] || ''
  return `<strong class="${cls}">${esc(name)}</strong>${icon ? '<span class="role-icon">' + icon + '</span>' : ''}`
}

const eventClass = computed(() => {
  const e = props.event
  if (e.type === 'round_start' || e.type === 'game_end') return 'live-round'
  return ''
})

const content = computed(() => {
  const e = props.event
  switch (e.type) {
    case 'narrator':
      return `<span class="narrator-text">${esc(zh(e.message))}</span>`

    case 'propose':
    case 'speak':
    case 'team_vote':
    case 'team_approved':
    case 'team_rejected':
    case 'lady_used':
    case 'quest_result':
    case 'assassination':
      if (props.gameType==='avalon') {
        const labels={lady_used:'湖中仙女',propose:'提队',speak:'讨论',team_vote:'公开投票',team_approved:'组队通过',team_rejected:'组队否决',quest_result:'任务结算',assassination:'刺杀'}
        return '<span class="live-label">'+labels[e.type]+'</span> '+esc(e.message || '')+(e.fallback?' · 规则代行':'')
      }
      return esc(e.message || '')
    case 'game_start': {
      if (e.gameType==='avalon') return '<strong>阿瓦隆</strong> · '+e.players.length+' 位玩家已入座，身份保密。'+(e.ladyHolder?' 湖中仙女由'+esc(String(e.ladyHolder))+'号持有。':'')
      const count = e.players?.length || '?'
      if (e.gameType === 'werewolf') {
        const roleList = (e.players || []).map(p => {
          const icon = ROLE_ICONS[p.role] || ''
          const cls = p.party === 'werewolf' ? 'player-evil' : 'player-good'
          return `<strong class="${cls}">${esc(p.name)}</strong>${icon ? '<span class="role-icon">' + icon + '</span>' : ''}: <span class="${p.party === 'werewolf' ? 'live-fascist' : 'live-liberal'}">${esc(zh(p.role || p.party))}</span>`
        }).join(', ')
        return `<span class="narrator-text">狼人杀 · ${count} 人局，身份如下 ${roleList}</span>`
      }
      if (e.gameType === 'undercover') {
        const roleList = (e.players || []).map(p => {
          const cls = p.party === 'undercover' ? 'player-evil' : 'player-good'
          const wordCls = p.party === 'undercover' ? 'live-fascist' : 'live-liberal'
          return `<strong class="${cls}">${esc(p.name)}</strong>: <span class="${wordCls}">${esc(zh(p.role))}</span> (<span class="${wordCls}">${esc(p.word || '?')}</span>)`
        }).join(', ')
        return `<span class="narrator-text">谁是卧底 · ${count} 人局，身份如下 ${roleList}。玩家各自只知道词语。</span>`
      }
      if (e.gameType === 'two-rooms') {
        const names = (e.players || []).map(p => pname(p.name)).join(', ')
        return `<span class="narrator-text">两室一弹 · ${count} 人局，${names}。蓝队保护总统，红队派出爆破手，三轮交换后揭晓胜负。</span>`
      }
      const names = (e.players || []).map(p => pname(p.name)).join(', ')
      return `<span class="narrator-text">秘密独裁者 · ${count} 人局，${names}。身份已秘密分配。</span>`
    }

    case 'game_paused':
      return `<span class="narrator-text">对局暂停</span>`

    case 'game_resumed':
      return `<span class="narrator-text">对局继续</span>`

    case 'round_start':
      return `<strong>轮次 ${e.round}</strong> - 总统 ${pname(e.president)}`

    case 'nomination':
      return `<span class="live-label">提名</span> ${pname(e.president)} 提名 ${pname(e.chancellor)}`

    case 'fact_check':
    case 'analysis': return null
    case 'thought':
      if (props.gameType !== 'werewolf') {
        return `<span class="live-label live-thought">私下分析</span> ${pname(e.player)}: <span class="thought-text">${strip(e.message || e.thought)}</span>`
      }
      return `<span class="live-label live-thought">心理分析</span> ${pname(e.player)}: <span class="thought-text">${strip(monologue(e.thought || e.message) || neutralNote)}</span>`

    case 'discussion': {
      const stanceTag = e.stance ? ` <span class="stance-tag stance-${e.stance}">${esc(zh(e.stance))}</span>` : ''
      return `<span class="live-label">发言</span> ${pname(e.player)}${stanceTag}: ${strip(e.message)}`
    }

    case 'vote': {
      if (e.message) return `<span class="live-label">放逐投票</span> ${pname(e.player)}: ${esc(e.message)}`
      if (e.vote) {
        const cls = e.vote === 'ja' ? 'live-liberal' : 'live-fascist'
        return `<span class="live-label">投票</span> ${pname(e.player)}: <span class="${cls}">${esc(zh(e.vote))}</span>`
      }
      return `<span class="live-label">投票</span> ${pname(e.player)}: ${pname(e.target) || '弃票'}`
    }

    case 'election_result': {
      const cls = e.passed ? 'live-liberal' : 'live-fascist'
      return `<span class="live-label">选举</span> <span class="${cls}">${e.passed ? '通过' : '未通过'}</span> (${e.ja} 赞成 / ${e.nein} 反对)`
    }

    case 'president_action':
      return `<span class="live-label">总统</span> 声明 ${strip(e.claim?.slice(0, 120))}`

    case 'chancellor_action':
      return `<span class="live-label">总理</span> 声明 ${strip(e.claim?.slice(0, 120))}`

    case 'policy_enacted': {
      const cls = e.policy === 'liberal' ? 'live-liberal' : 'live-fascist'
      return `<span class="live-label">政策</span> <span class="${cls}">${esc(zh(e.policy))}</span> 已执行 (自由派：${e.liberal}/5 法西斯：${e.fascist}/6)`
    }

    case 'power':
      return `<span class="live-label">权力</span> ${esc(zh(e.power))}: ${pname(e.president)} 指定 ${pname(e.target) || '无'}`

    case 'veto_proposed':
      return `<span class="live-label live-fascist">否决</span> ${pname(e.chancellor)} 提出否决`

    case 'veto_accepted':
      return `<span class="live-label">否决</span> ${pname(e.president)} 同意否决，弃掉两张牌。`

    case 'veto_rejected':
      return `<span class="live-label live-fascist">否决</span> ${pname(e.president)} 拒绝否决，总理必须出牌。`

    case 'vote_swing': {
      const swings = e.swings || 0
      const details = (e.preVotes || []).map((pv, i) => {
        const post = e.postVotes?.[i]
        const changed = pv.intention !== post?.intention
        return changed ? `${esc(pv.player)}: ${esc(zh(pv.intention))} → ${esc(zh(post.intention))}` : null
      }).filter(Boolean).join(', ')
      return `<span class="live-label">改票</span> ${swings} 人改票${details ? ': ' + details : ''}`
    }

    // Two Rooms events
    case 'room_header':
      return `<div class="room-header room-header-${e.room?.toLowerCase()}">房间 ${esc(e.room)} <span class="room-players">${esc(e.playerNames || e.players)}</span></div>`

    case 'share':
      return `<span class="live-label">展示</span> ${pname(e.player)} 展示 ${e.shareType === 'card' ? '身份牌' : '阵营颜色'} 给 ${pname(e.target)}`

    case 'leader_vote':
      return `<span class="live-label">提名</span> ${pname(e.voter)} 投给 ${pname(e.pick)}`

    case 'leader_elected':
      return `<span class="live-label live-liberal">队长</span> ${pname(e.player)} 当选`

    case 'hostage_selected':
      return `<span class="live-label">人质</span> 甲房派出 ${(e.roomA||[]).map(n => pname(n)).join(', ')} | 乙房派出 ${(e.roomB||[]).map(n => pname(n)).join(', ')}`

    case 'exchange':
      return `<span class="live-label live-fascist">交换</span> ${(e.aToB||[]).map(n => pname(n)).join(', ')} 前往乙房 | ${(e.bToA||[]).map(n => pname(n)).join(', ')} 前往甲房`

    case 'gambler_prediction':
      return `<span class="live-label">赌徒</span> ${pname(e.player)} 预测 <span class="${e.prediction === 'blue' ? 'live-liberal' : 'live-fascist'}">${esc(zh(e.prediction))}</span>`

    // Werewolf: Mayor election
    case 'mayor_candidacy':
      return `<span class="live-label">${e.runs ? '参选' : '弃选'}</span> ${pname(e.player)}: ${strip(e.reason)}`

    case 'vote_reason': {
      const badge = e.consistency === 'match' || e.consistency === 'flip'
        ? '<small class="live-label live-'+e.consistency+'">'+consistencyLabels[e.consistency]+'</small> ' : ''
      return badge + `<span class="live-label">投票理由</span> ${pname(e.player)}: ${esc(e.message)}`
    }

    case 'mayor_vote':
      if (e.message) return `<span class="live-label">警长投票</span> ${pname(e.voter)}: ${esc(e.message)}`
      return `<span class="live-label">警长投票</span> ${pname(e.voter)} 投给 ${pname(e.pick)}`

    case 'mayor_elected':
      return `<span class="live-label live-liberal">警长</span> ${pname(e.player)} 当选警长`

    case 'mayor_successor':
      if (!e.to) return pname(e.from) + ' 撕毁了警徽'
      return `<span class="live-label">继任</span> ${pname(e.to)} 接过警徽，原警长 ${pname(e.from)}`

    // Werewolf: Wolf chat
    case 'wolf_chat':
      return `<span class="live-label live-fascist">狼队密谈</span> ${pname(e.player)}: ${strip(e.message)}`

    // Werewolf events
    case 'withdrawal':
    case 'provider_attempt_error': {
      const info = [e.time, e.player, e.provider+'/'+e.model, '第'+e.attempt+'次请求', 'HTTP '+e.status,
        e.providerCode, e.providerMessage, e.retryAfter && 'Retry-After: '+e.retryAfter,
        e.requestId && '请求 ID: '+e.requestId]
      return '<span class="live-label">接口报错</span> '+esc(info.filter(Boolean).join(' · '))
    }
    case 'fallback_warning':
      return '<strong class="live-evil">连续代行警告</strong> '+esc(e.message)
    case 'provider_error':
    case 'model_pass':
    case 'explosion_expired':
    case 'budget_exceeded':
    case 'budget_warning':
      return `<span class="live-label">主持提示</span> ${esc(e.message)}`
    case 'campaign':
    case 'pk':
    case 'last_words':
    case 'muted':
    case 'election_start':
    case 'explosion':
    case 'hunter_shot':
      return `<span class="live-label">${({campaign:'竞选发言',pk:'加赛发言',last_words:'遗言',muted:'禁言',election_start:'警选',explosion:'自爆',hunter_shot:'开枪'})[e.type]}</span> ${e.player ? pname(e.player) : ''} ${esc(e.message)}`
    case 'guard_action':
      return `<span class="live-label">守卫</span> ${e.target ? '守护 '+pname(e.target) : '空守'}`
    case 'night_start':
      return `<strong>第 ${e.round} 夜</strong>`

    case 'wolf_action':
      return `<span class="live-label live-fascist">狼人</span> ${e.target ? '袭击 ' + pname(e.target) : '空刀'}`

    case 'seer_action':
      return `<span class="live-label live-liberal">预言家</span> 查验 ${pname(e.target)}: ${e.result === 'werewolf' ? '<span class="live-fascist">狼人</span>' : '<span class="live-liberal">好人</span>'}`

    case 'witch_decision': {
      const parts = [`<span class="live-label">${ROLE_ICONS.witch} 女巫</span>`]
      if (!e.wolfTarget) {
        parts.push(e.known === false ? '解药已用，无法获知刀口' : '无人被袭击')
      } else if (e.saved) {
        parts.push(`救下 ${pname(e.wolfTarget)}`)
      } else {
        parts.push(`放弃救治 ${pname(e.wolfTarget)}`)
      }
      if (e.killTarget) {
        parts.push(`并毒杀 ${pname(e.killTarget)}`)
      }
      return parts.join(' ')
    }

    case 'witch_save':
    case 'witch_kill':
      return null // covered by witch_decision

    case 'dawn': {
      if (!e.deaths?.length) return `<span class="live-label live-liberal">天亮</span> 平安夜`
      const deathDescs = e.deaths.map(d => pname(d.name)).join('、')
      return `<span class="live-label live-fascist">天亮</span> ${deathDescs} 出局`
    }

    // Undercover: clue events
    case 'clue_phase_start':
      return null // narrator covers it

    case 'clue':
      return `<span class="live-label live-clue">线索</span> ${pname(e.player)}: <strong>${esc(e.clue)}</strong>`

    case 'elimination':
      return `<span class="live-label live-fascist">淘汰</span> ${pname(e.player)} (${esc(zh(e.role))}) 获得 ${e.votes} 票`

    case 'runoff':
      return `<span class="live-label live-fascist">加投</span> 平票 ${(e.tied||[]).map(n => pname(n)).join('、')}`

    case 'no_elimination':
      return `<span class="live-label">投票</span> 仍平票，无人出局。`

    case 'error':
      return `<div class="live-error">模型错误: ${esc(zh(e.message))}</div>`

    case 'game_end': {
      if (props.gameType==='avalon') return '<strong>终局</strong> '+esc(zh(e.winner))+' · '+esc(zh(e.reason))
      const isGood = e.winner === 'liberal' || e.winner === 'villager' || e.winner === 'civilian'
      const cls = isGood ? 'live-liberal' : 'live-fascist'
      return `<strong>对局结束</strong> - <span class="${cls}">${esc(zh(e.winner))}</span> 获胜！ (${esc(zh(e.reason))})`
    }

    default:
      return `<span class="live-label">${esc(e.type)}</span> ${esc(JSON.stringify(e).slice(0, 100))}`
  }
})
</script>

<style scoped>
:deep(.live-match) {color:#70f6c9}
:deep(.live-flip) {color:#ffb174}
</style>
