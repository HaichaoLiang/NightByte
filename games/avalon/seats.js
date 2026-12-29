const brands = [
  [/^(?:chat[ -]?gpt|gpt|o[134])(?=[\d. _-]|$)/i, 'Chat GPT'],
  [/^grok/i, 'Grok'],
  [/^deepseek/i, 'DeepSeek'],
  [/^claude/i, 'Claude'],
  [/^gemini/i, 'Gemini'],
  [/^kimi/i, 'Kimi'],
  [/^glm/i, 'GLM'],
  [/^(?:doubao|豆包)/i, '豆包'],
  [/^(?:qwen|通义千问)/i, 'Qwen'],
]

export function seatNames(options, count) {
  const labels = Array.from({ length: count }, (_, i) => {
    const model = options.playerModels?.[i] || options.model
    const label = options.modelLabels?.[i]?.trim() || model
    const id = model.split('/').pop()
    return brands.find(([pattern]) => pattern.test(id) || pattern.test(label))?.[1] || label
  })
  const used = new Set()
  return labels.map((label, i) => {
    let name = label
    if (labels.indexOf(label) !== labels.lastIndexOf(label) || label === '弃票') {
      name = label + ' · ' + (i+1) + '号'
    }
    while (used.has(name)) name += ' · ' + (i+1) + '号'
    used.add(name)
    return name
  })
}
