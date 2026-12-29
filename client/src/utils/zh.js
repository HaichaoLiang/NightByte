const labels = {
  avalon:'阿瓦隆', five_rejections:'五次否决', three_failed_quests:'三次任务失败',
  assassination_hit:'刺客命中梅林', assassination_miss:'梅林逃过刺杀',
  guard: '守卫', wolf_king: '狼王', gods_eliminated: '神职全部出局',
  civilians_eliminated: '平民全部出局', wolves_eliminated: '狼人全部出局',
  defense: '辩护', analysis: '分析', pass: '过', attack: '质疑', ja: '赞成', nein: '反对',
  grey: '灰队', card: '身份牌', member: '队员', color: '阵营颜色', draw: '平局',
  grey_team: '灰队', execution: '处决', investigation: '调查', policy_peek: '查看牌堆', support: '支持', oppose: '反对',
  investigate: '调查', special_election: '特别选举', peek: '查看牌堆', kill: '处决',
  question: '质疑', suspicion: '怀疑', accuse: '指控', defend: '辩护',
  good: '好人', evil: '反方', execute: '处决', yes: '是', no: '否',
  blue_agent: '蓝队特工', red_agent: '红队特工',
  werewolf: '狼人', villager: '村民', witch: '女巫', seer: '预言家', hunter: '猎人',
  liberal: '自由派', fascist: '法西斯', dictator: '独裁者', civilian: '平民', undercover: '卧底',
  red: '红队', blue: '蓝队', president: '总统', bomber: '爆破手', gambler: '赌徒',
  blue_team: '蓝队', red_team: '红队',
  accusation: '指控', neutral: '中立',
  wolves_parity: '狼人数量达到好人人数',
  villagers_eliminated: '好人全部出局', undercover_eliminated: '卧底被识破', undercover_survived: '卧底存活到最后',
  bomber_with_president: '爆破手与总统同房', president_safe: '总统安全',
  dictator_elected: '独裁者当选总理', dictator_killed: '独裁者被处决',
  liberal_policies: '自由派政策达标', fascist_policies: '法西斯政策达标',
  provider_error: '模型或渠道连续配置错误，比赛已停止',
  token_budget: '达到本局 Token 预算上限',
  max_rounds: '达到轮次上限', stopped_by_user: '手动停止', llm_error: '模型调用失败',
  running: '进行中', paused: '已暂停', finished: '已结束', error: '错误'
}
export function zh(value) {
  if (!value) return ''
  return labels[String(value).toLowerCase()] || String(value).replace(/\b(werewolf|seer|witch|villager|civilian|undercover)\b/g, key => labels[key])
}
