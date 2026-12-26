import test from 'node:test'
import assert from 'node:assert/strict'
import { askLLM, askLLMSession, setKeyLookup } from './llm-client.js'
import { clearGameSessions, getGameSessions } from './session-manager.js'

test('Claude 单次调用和独立玩家会话均跳过思考块，拼接完整正文', async t => {
  const options = {
    model: 'claude-sonnet-5-6', gameId: 'test-claude-blocks', playerName: '1号',
    systemPrompt: '只返回动作', userPrompt: '是否上警？', retries: 0,
  }
  setKeyLookup(() => ({api_key: 'mock-claude-blocks'}), () => 'anthropic')
  t.after(() => {
    setKeyLookup(null, null)
    clearGameSessions(options.gameId)
  })
  let content = [
    {type:'thinking',thinking:'不公开的判断'},
    {type:'text',text:'{"action":'},
    {type:'text',text:'"run"}'},
  ]
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    type:'message', role:'assistant', content,
    stop_reason:content.length > 1 ? 'end_turn' : 'max_tokens',
    usage:{input_tokens:1,output_tokens:1},
  }))
  assert.equal(await askLLM(options), '{"action":"run"}')
  assert.equal(await askLLMSession(options), '{"action":"run"}')
  content = [{type:'thinking',thinking:'不公开的判断'}]
  await assert.rejects(askLLMSession(options), /max_tokens.*thinking/)
  const messages = Object.values(getGameSessions(options.gameId))[0].messages
  assert.deepEqual(messages.map(m => m.role), ['user','assistant'])
  assert.equal(messages[1].content,'{"action":"run"}')
  content = []
  await assert.rejects(askLLM(options), /max_tokens.*empty/)
})
