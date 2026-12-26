import { invalidateProvider, getTokenUsage, clearTokenUsage } from './llm-client.js'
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


function compatible(t, key='mock') {
  setKeyLookup(()=>({api_key:key,base_url:'https://test.invalid/v1'}),()=> 'openai')
  t.after(()=>setKeyLookup(null,null))
  return {gameId:'test-openai',model:'test',systemPrompt:'规则',userPrompt:'发言'}
}

test('429 按 Retry-After 退避，403 也能重试，每次最多两次',async t=>{
  const options = compatible(t)
  const calls = []
  const codes = [429,200,403,200]
  const times = []
  t.mock.method(globalThis,'fetch',async (_,opts)=>{
    times.push(Date.now())
    calls.push(opts.signal)
    const status = codes.shift()
    if (status===200) return Response.json({choices:[{message:{content:'过'}}]})
    return Response.json({error:{message:'please retry'}},{status,headers:{'retry-after':'0.1'}})
  })
  assert.equal(await askLLM(options),'过')
  assert.equal(await askLLMSession(options),'过')
  assert(times[1]-times[0]>=95)
  assert(times[3]-times[2]>=95)
  assert.equal(calls.length,4)
  assert.equal(new Set(calls).size,4)
  clearGameSessions(options.gameId)
  clearTokenUsage(options.gameId)
})

test('只含推理字段的响应不会被当成公开回答，空正文照计费', async t=>{
  const opts = compatible(t)
  let n=0
  t.mock.method(globalThis,'fetch',async ()=>{
    n++
    return Response.json({choices:[{message:{content:'',reasoning_content:'PRIVATE_REASONING'}}],
      usage:{prompt_tokens:30,completion_tokens:40,prompt_tokens_details:{cached_tokens:18}}})
  })
  await assert.rejects(askLLM(opts),/正文/)
  assert.equal(n,2)
  assert.equal(getTokenUsage(opts.gameId).totalSent,60)
  assert.equal(getTokenUsage(opts.gameId).output,80)
  clearTokenUsage(opts.gameId)
})

test('兼容渠道使用完整模型编号解析，发送原始模型名',async t=>{
  const calls = []
  const endpoints = {
    'route1': 'https://one.invalid/v1',
    'route2': 'https://two.invalid/v1',
  }
  setKeyLookup(id=>({api_key:'fake',base_url:endpoints[id]}),key=>{
    const [provider_id,model_id]=key.split('/')
    return {provider_id,model_id}
  })
  t.after(()=>setKeyLookup(null,null))
  t.mock.method(globalThis,'fetch',async (url,opt)=>{
    calls.push([url,JSON.parse(opt.body).model])
    return Response.json({choices:[{message:{content:'ok'}}]})
  })
  for (const provider of Object.keys(endpoints)) {
    await askLLM({gameId:'routes',model:provider+'/kimi-k3',systemPrompt:'system',userPrompt:'user'})
  }
  assert.deepEqual(calls, Object.values(endpoints).map(url=>[url+'/chat/completions','kimi-k3']))
  clearTokenUsage('routes')
})

test('密钥相同尾缀时 Claude 与 Google 都使用更新后的密钥', async t=>{
  let key='first-same-tail'
  const opts={gameId:'key-update',systemPrompt:'system',userPrompt:'user',retries:0}
  const calls=[]
  setKeyLookup(()=>({api_key:key}),model=>model.startsWith('claude')?'anthropic':'google')
  t.after(()=>{
    setKeyLookup(null,null)
    invalidateProvider('google')
    invalidateProvider('anthropic')
    clearTokenUsage(opts.gameId)
  })
  t.mock.method(globalThis,'fetch',async (url,opt)=>{
    const headers = new Headers(opt?.headers || url.headers)
    calls.push(headers.get('x-api-key') || headers.get('x-goog-api-key'))
    if(headers.has('x-api-key')) return Response.json({type:'message',role:'assistant',content:[{type:'text',text:'ok'}],usage:{input_tokens:1,output_tokens:2}})
    return Response.json({candidates:[{content:{role:'model',parts:[{text:'ok'}]}}],usageMetadata:{promptTokenCount:1,candidatesTokenCount:1}})
  })
  for (const model of ['claude-test','gemini-test']) {
    key='first-same-tail'
    assert.equal(await askLLM({...opts,model}),'ok')
    key='next-same-tail'
    assert.equal(await askLLM({...opts,model}),'ok')
  }
  assert.deepEqual(calls,['first-same-tail','next-same-tail','first-same-tail','next-same-tail'])
})
