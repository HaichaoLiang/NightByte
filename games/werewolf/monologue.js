export const neutralNote = '正在做决定。'

// Match refusals about the requested field, not in-character secrecy such as “我不能透露身份”.
const refusals = [
  /(?:不能|无法|不便|不会|拒绝|不予|不可|不)(?:向你)?(?:提供|展示|披露|公开|透露|分享|输出|给出|呈现|写出|显示|生成)(?:我的|具体|详细|真实|模型|隐藏|该|此|任何|的)*(?:私下分析|私下判断|私人推理|私密|内部|内在|内心|心理|思维|思考|推理|思路|分析过程|角色独白|thought)/i,
  /(?:私下分析|内部推理|思维链|内心活动|角色独白)(?:无法|不便|不予|不)(?:提供|展示|公开|透露)/,
  /(?:can(?:not|'t)|won't|unableto|willnot)(?:provide|share|reveal|disclose|show)(?:my|the|any)?(?:private|internal|hidden|chainofthought|reasoning|thoughts)/i,
  /^(?:抱歉|对不起|很抱歉|sorry)?(?:我)?(?:无法|不能|不便|拒绝)(?:回答|提供|作答|回应|满足该请求)[。.!！]?$/i,
]

export function monologue(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  const normalized = text.normalize('NFKC').replace(/[\s\p{Cf}*、，。:：]/gu,'').replaceAll('’',"'")
  return refusals.some(pattern => pattern.test(normalized)) ? '' : text
}
