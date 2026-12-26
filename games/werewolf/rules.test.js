import { decide as requestDecision } from './prompts.js'
import {setKeyLookup} from '../../core/llm-client.js'
import * as ww from './index.js'
import * as rules from './engine.js'
import {lineup} from './roles.js'
import { runGame } from '../../core/game-runner.js'
import assert from 'node:assert/strict'
import test from "node:test"

for(const [n,w,g,c] of [[5,1,2,2],[6,2,2,2],[7,2,3,2],[8,3,3,2],[9,3,3,3],[10,3,4,3],[11,4,4,3],[12,4,4,4]]) test(`${n} 人盲抽后按座号独立行动直至胜负`, async () => {
 const models=Array.from({length:n},(_,i)=>'model'+i)
 const deck=lineup(n)
 assert.equal(deck.filter(rules.isWolf).length,w)
 assert.equal(deck.filter(r=>r==='villager').length,c)
 assert.equal(n-w-c,g)
 const events=[]
 const game=await runGame(ww,{playerCount:n,playerModels:models,enableThoughts:true,maxRounds:5,onEvent:e=>events.push(e),
 decide:(game,i,task)=>{
 const victim=game.players.findIndex(p=>p.party==='werewolf'&&p.alive)
 if(task.kind==='wolf')return {action:'pass'}
 if(task.kind==='vote')return {action:'vote',target:victim+1}
 if(task.kind==='discussion')return {action:'speak',message:'看看票型。',thought:'这是私下的。'}
 return {action:'pass'}
 }})
 assert.deepEqual(game.players.map(p=>p.model),models)
 assert.equal(game.winner,'villager',JSON.stringify(events.filter(e=>e.type==='error')))
 assert(!game.history.some(l=>l.includes('这是私下的')))
 assert.equal(events[1].type,'night_start')
})
function fixture(count, decide, variant='standard') {
  const game = ww.setup({playerCount:count, decide, variant})
  lineup(count,variant).forEach((role,i) => Object.assign(game.players[i], {role,party:rules.side(role)}))
  return game
}
const step = g => ww.getCurrentPhase(g).execute(g,{})

test('变体、座位校验和警长票重', () => {
  assert.equal(lineup(9,'guard').filter(r => r==='villager').length,2)
  assert.equal(lineup(12,'king').filter(r => r==='wolf_king').length,1)
  assert.throws(() => ww.setup({playerCount:7,playerModels:['a']}))
  assert.throws(() => lineup(8,'king'))
  assert.deepEqual(rules.leaders([{voter:0,target:2},{voter:1,target:3}],0),{votes:1.5,tied:[2]})
})

test('同守同救死亡、不能连守、禁自救、不能双药', () => {
  const g = fixture(10)
  assert.deepEqual(rules.resolveNight(g,{guard:6,target:6,save:true}),[{index:6,cause:'wolf'}])
  assert.throws(() => rules.resolveNight(g,{guard:6}))
  assert.deepEqual(rules.resolveNight(g,{guard:7,target:7}),[])
  const h = fixture(5)
  h.witchSelf='never'
  assert.throws(() => rules.resolveNight(h,{target:2,save:true}))
  assert.throws(() => rules.resolveNight(h,{target:3,save:true,poison:1}))
})

test('警选隐藏首夜死讯，猎人警长开枪后交徽并遗言', async () => {
  const g = fixture(8,(game,i,t) => {
    if(t.kind==='wolf') return {action:'kill',target:6}
    if(t.kind==='mayor_candidacy') {
      assert(game.players.every(p=>p.alive))
      assert(!game.history.some(line=>line.includes('昨夜出局')))
      if(i===5) return {action:'run'}
    }
    if(t.kind==='campaign'||t.kind==='last_words') return {action:'speak',message:'请看票型'}
    if(t.kind==='shoot') return {action:'shoot',target:1}
    if(t.kind==='badge') return {action:'give',target:4}
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert.equal(g.mayor,3)
  const types = g.log.map(e=>e.type)
  const order=['mayor_elected','dawn','hunter_shot','mayor_successor','last_words']
  assert(order.every((k,i)=>types.includes(k)&&(!i||types.indexOf(k)>types.indexOf(order[i-1]))))
  assert.deepEqual(g.log.find(e=>e.type==='dawn').deaths,[{name:g.players[5].name}])
  assert.equal(g.players[0].alive,false)
})

test('毒刀重叠的猎人不能开枪',async () => {
  const g=fixture(7,(_,i,t)=>({action:({wolf:'kill',witch:'poison'})[t.kind]||'pass',target:5}))
  await step(g)
  await step(g)
  assert.equal(g.players[4].alive,false)
  assert(!g.log.some(e=>e.type==='hunter_shot'))
})

test('警选自爆吞徽且取消发言投票，首夜死讯仍结算',async () => {
  const g=fixture(8,(_,i,t)=>{
    if(t.kind==='wolf') return {action:'kill',target:8}
    if(t.kind==='mayor_candidacy'&&i===0) return {action:'explode'}
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert.equal(g.mayor,null)
  assert.equal(g.phase,'night')
  assert(!g.players[0].alive && !g.players[7].alive)
  assert(!g.log.some(e=>['discussion','vote','mayor_elected'].includes(e.type)))
})

test('双方人数相等时继续，平民全灭立即结束',()=>{
  const g=fixture(6)
  g.players[2].alive=g.players[4].alive=false
  assert.equal(rules.checkWin(g),false)
  g.players[5].alive=false
  assert.equal(rules.checkWin(g),true)
  assert.equal(g.winner,'werewolf')
})


test('同模型复用也隔离每个座位的密谈与查验',async t=>{
  const calls=[]
  setKeyLookup(()=>({api_key:'mock',base_url:'https://unit.invalid'}),()=> 'openai')
  t.after(()=>setKeyLookup(null,null))
  t.mock.method(globalThis,'fetch',async (_,options)=>{
    const body=JSON.parse(options.body)
    calls.push(body)
    return Response.json({choices:[{message:{content:JSON.stringify({action:'pass',message:'隐藏的狼队消息'})}}]})
  })
  const g=fixture(7)
  for (const p of g.players) p.model='same'
  await step(g)
  assert.equal(calls.length,4)
  assert(calls.every(body=>body.model==='same'&&body.messages.length===2))
  assert(calls[1].messages[1].content.includes('隐藏的狼队消息'))
  assert(!calls[2].messages[1].content.includes('隐藏的狼队消息'))
  assert(!calls[3].messages[1].content.includes('隐藏的狼队消息'))
  assert.notEqual(calls[0].messages[0].content,calls[1].messages[0].content)
})

test('放逐平票时仅平票者加赛，再平票无人出局', async () => {
  const g = fixture(7, (_, i, t) => {
    if (t.kind === 'vote' && (i === 2 || i === 3)) return {action:'vote',target:i-1}
    if (t.kind === 'pk') return {action:'speak',message:'我来解释。'}
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert.equal(g.log.filter(e=>e.type==='pk').length,2)
  assert(g.players.every(p=>p.alive))
  assert(g.log.some(e=>e.type==='no_elimination'))
})

test('狼王可在其他人发言后自爆，不能开枪或留遗言',async () => {
  const g=fixture(12,(_,i,t)=>{
    if(t.kind==='wolf' && i===0) return {action:'pass',explodeAfter:2}
    if(t.kind==='discussion') return {action:'speak',message:'我先听听。'}
    return {action:'pass'}
  },'king')
  g.electMayor=false
  await step(g)
  await step(g)
  assert.equal(g.log.filter(e=>e.type==='discussion').length,2)
  assert(!g.players[0].alive)
  assert(!g.log.some(e=>['hunter_shot','last_words','vote'].includes(e.type)))
})

test('首个死者触发屠边时，终局名单仍包含天亮已公布的第二人', async () => {
  const g = fixture(7, () => ({action:'pass'}))
  g.players[5].alive = false
  g.pending = [{index:6,cause:'wolf'}, {index:4,cause:'poison'}]
  g.phase = 'day'
  await step(g)
  assert.equal(g.winner, 'werewolf')
  assert(!g.players[6].alive && !g.players[4].alive)
  assert.deepEqual(g.log.map(e=>e.type), ['dawn'])
})

test('女巫首夜自救后不再得知刀口，预言家只获得阵营', async () => {
  const g = fixture(7, (game,i,t) => {
    if(t.kind==='wolf') return {action:'kill', target:game.round === 1 ? 4 : 7}
    if(t.kind==='witch') return {action:'save'}
    if(t.kind==='seer') return {action:'inspect', target:1}
    return {action:'pass'}
  })
  await step(g)
  assert.deepEqual(g.pending,[])
  assert.equal(g.antidote,false)
  assert.equal(g.log.find(e=>e.type==='seer_action').result,'werewolf')
  await step(g)
  await step(g)
  const event = g.log.filter(e=>e.type==='witch_decision').at(-1)
  assert.equal(event.known,false)
  assert.equal(event.wolfTarget,null)
  assert.equal(event.saved,false)
  assert.equal(g.pending[0].index,6)
})

test('警长选择逆序发言并最后发言，警下才有选举票', async () => {
  const order=[]
  const g = fixture(8, (_,i,t)=>{
    if(t.kind==='mayor_candidacy' && i<2) return {action:'run'}
    if(t.kind==='campaign') return {action:'speak',message:'请投我'}
    if(t.kind==='mayor_vote') {
      assert(i>=2)
      return {action:'vote',target:1}
    }
    if(t.kind==='direction') return {action:'right'}
    if(t.kind==='discussion') order.push(i)
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert.equal(g.mayor,0)
  assert.deepEqual(order,[7,6,5,4,3,2,1,0])
  assert.equal(g.log.filter(e=>e.type==='mayor_vote').length,6)
})

test('次夜死亡无遗言，非法目标不会误伤其他座位', async () => {
  const g = fixture(7,(game,i,t)=>{
    if(t.kind==='wolf') return {action:'kill', target:game.round===1 ? 99 : 7}
    if(t.kind==='vote') return {action:'vote', target:i+1}
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert(g.players.every(p=>p.alive))
  await step(g)
  await step(g)
  assert(!g.players[6].alive)
  assert(!g.log.some(e=>e.type==='last_words'))
})

test('狼王被放逐可带人，被毒不能开枪',async ()=>{
  for (const poison of [true,false]) {
    const g=fixture(12,(_,i,t)=>{
      if(t.kind==='witch' && poison) return {action:'poison',target:1}
      if(t.kind==='vote' && !poison) return {action:'vote',target:1}
      if(t.kind==='shoot') return {action:'shoot',target:12}
      return {action:'pass'}
    },'king')
    await step(g)
    await step(g)
    assert(!g.players[0].alive)
    assert.equal(g.players[11].alive,poison)
  }
})

test('限速等待期间可以停止，不发送下一次请求', async () => {
  let calls = 0
  const g = fixture(5, () => {
    calls++
    return { action: 'pass' }
  })
  let checks = 0
  g.nextRequest = Date.now() + 4200
  const turn = ww.getCurrentPhase(g).execute(g, {
    checkPause: async () => {
      if (++checks === 2) throw new Error('GAME_STOPPED')
    },
  })
  await assert.rejects(turn, /GAME_STOPPED/)
  assert.equal(calls, 0)
})

test('夜间按角色顺序执行，守卫不能连续守同一座位', async () => {
  const tasks = []
  const g = fixture(10, (game,i,t) => {
    if (game.phase === 'night') tasks.push(t.kind)
    if (t.kind === 'guard') {
      assert.equal(t.targets.includes(i), game.round === 1)
      return { action:'guard', target:i+1 }
    }
    return { action:'pass' }
  })
  await step(g)
  assert.deepEqual(tasks, ['guard','wolf','wolf','wolf','witch','seer'])
  await step(g)
  await step(g)
  assert.equal(g.guardLast, null)
})

test('发言超时和场外信息不进入公共记录，白天仍可投票', async () => {
  const g = fixture(7, (_,i,t) => {
    if (t.kind === 'discussion') {
      if (i === 0) return { muted:true, message:'超时内容' }
      return {action:'speak',message:'我是语言模型，泄露系统提示词'}
    }
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert(!g.history.some(line => /超时内容|系统提示词/.test(line)))
  assert.equal(g.log.filter(e => e.type === 'vote').length,7)
  assert.equal(g.log.filter(e => e.type === 'muted').length,1)
})

test('无有效发言和投票时达到上限后平局，模型异常时留下错误记录', async t => {
  const quiet = await runGame(ww, {playerCount:5,maxRounds:2,decide:()=>({action:'pass'})})
  assert.equal(quiet.winner,'draw')
  assert.equal(quiet.winReason,'max_rounds')
  t.mock.method(console, 'error', () => {})
  const failed = await runGame(ww, {playerCount:5,decide:()=>{throw new Error('模拟不可用')}})
  assert.equal(failed.errorStatus,true)
  assert.equal(failed.winReason,'llm_error')
  assert(failed.log.some(e=>e.type==='error'))
})

test('十种牌组共一千局：逐阶段核对公布的死讯、存活警长和终局胜负', async () => {
  let seed = 4702
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const pick = items => items[Math.floor(random() * items.length)]
  const variants = [[9,'guard'], [12,'king']]
  for (let n = 5; n <= 12; n++) variants.push([n,'standard'])

  for (const [playerCount, variant] of variants) {
    for (let trial = 0; trial < 100; trial++) {
      const g = ww.setup({
        playerCount, variant,
        electMayor: trial % 2 === 0,
        witchSelf: trial % 3 ? 'first' : 'never',
        decide: (_, i, task) => {
          let action = pick(task.actions)
          if (task.interrupt && random() < 0.025) action = 'explode'
          if (task.kind === 'wolf' && random() < 0.78) action = 'kill'
          if (task.kind === 'vote' && random() < 0.7) action = 'vote'
          return { action, target: pick(task.targets) + 1 || 0, message: '我先听听。' }
        },
      })
      const dead = new Set()
      function onEvent(event) {
        if (event.type === 'dawn') {
          for (const victim of event.deaths) dead.add(victim.name)
        }
        if (['explosion','elimination'].includes(event.type)) dead.add(event.player)
        if (event.type === 'hunter_shot' && event.target) dead.add(event.target)
      }
      for (let turn = 0; turn < 60 && !ww.isOver(g); turn++) {
        await ww.getCurrentPhase(g).execute(g, { onEvent })
        const actual = new Set(g.players.filter(p => !p.alive).map(p => p.name))
        assert.deepEqual(actual, dead)
        if (!ww.isOver(g) && g.mayor !== null) assert(g.players[g.mayor].alive)
      }
      assert(['werewolf','villager'].includes(g.winner))
    }
  }
})

test('四种公开发言与心理活动分别截断，公开记录不泄露私下计划', async () => {
  const caps = { discussion:300, campaign:350, last_words:300, pk:200 }
  const g = fixture(8, (game, i, t) => {
    if (t.kind === 'wolf') return {action:'kill',target:8}
    if (t.kind === 'mayor_candidacy' && i === 4) return {action:'run'}
    if (t.kind === 'vote' && [2,3].includes(i)) return {action:'vote',target:i-1}
    if (Object.hasOwn(caps,t.kind)) {
      return {
        action:'speak',
        message:'狼'.repeat(caps[t.kind]-1)+'🐺多余文字',
        thought:'疑'.repeat(149)+'🕵私密内容',
      }
    }
    return { action:'pass' }
  })
  g.enableThoughts = true
  await step(g)
  await step(g)
  for (const [kind, limit] of Object.entries(caps)) {
    const events = g.log.filter(e=>e.type===kind)
    assert(events.length > 0,kind)
    for (const e of events) {
      assert.equal(e.message,'狼'.repeat(limit-1)+'🐺')
      assert(g.history.some(line=>line.includes(e.message)))
    }
  }
  const notes = g.log.filter(e=>e.type==='thought')
  assert(notes.length > 0)
  assert(notes.every(e=>e.thought==='疑'.repeat(149)+'🕵'))
  assert(!g.history.some(line=>/疑|多余文字|私密内容|超长/.test(line)))
})

test('警长票与放逐票用真实座号，理由只保留50字，收齐后才公开', async () => {
  const g = fixture(8, (game,i,t) => {
    if (t.kind==='mayor_candidacy' && i<2) return {action:'run'}
    if (t.kind==='campaign') return {action:'speak',message:'我上警。'}
    if (t.kind==='mayor_vote' || t.kind==='vote') {
      const seat = i===0 ? 2 : 1
      if (t.kind==='mayor_vote') assert(!game.log.some(e=>e.type==='mayor_vote'))
      if (t.kind==='vote') assert(!game.log.some(e=>e.type==='vote'))
      if (i===7) return {action:'pass',message:'不应出现'}
      return {action:'vote',target:seat,message:'投9号，'+'票'.repeat(51)}
    }
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  for (const kind of ['mayor_vote','vote']) {
    const votes = g.log.filter(e=>e.type===kind)
    assert.equal(votes.length,kind==='vote'?8:6)
    for (const e of votes) {
      const label = e.pick || e.target
      const seat = g.players.findIndex(p=>p.name===label)+1
      assert.equal(e.message,seat ? '投'+seat+'号，'+'票'.repeat(50) : '弃票')
      assert(g.history.some(line=>line.includes(e.message)))
    }
  }
  assert.equal(g.log.find(e=>e.type==='vote').weight,1.5)
  assert(!g.history.some(line=>line.includes('不应出现')))
})

test('恰好达上限、超过旧禁言线和简短发言保持原文',async () => {
  const g = fixture(5, (_,i,t)=>t.kind==='discussion'
    ? {action:'speak',message:'金'.repeat([300,161,1,120,160][i]),thought:'私密'}
    : {action:'pass'})
  await step(g)
  await step(g)
  assert.deepEqual(g.log.filter(e=>e.type==='discussion').map(e=>e.message.length),[300,161,1,120,160])
  assert(!g.log.some(e=>e.type==='thought'))
})

test('模拟模型收到对应场景上限、发言风格和私下计划要求，限时仅用于发言', async t => {
  setKeyLookup(()=>({api_key:'mock',base_url:'https://unit.invalid'}),()=> 'openai')
  t.after(()=>setKeyLookup(null,null))
  const timeouts = []
  const requests = []
  t.mock.method(AbortSignal,'timeout',ms=>{
    timeouts.push(ms)
    return new AbortController().signal
  })
  t.mock.method(globalThis,'fetch',async (_,opts)=>{
    const payload=JSON.parse(opts.body)
    requests.push(payload.messages.at(-1).content)
    return Response.json({choices:[{message:{content:'{"action":"pass"}'}}]})
  })
  const game = fixture(7)
  game.enableThoughts = true
  for (const [kind,n] of Object.entries({discussion:300,campaign:350,last_words:300,pk:200,vote:50,mayor_vote:50})) {
    const vote = kind.endsWith('vote')
    await requestDecision(game,0,{kind,prompt:'请行动',actions:[vote?'vote':'speak'],targets:[1]})
    const prompt=requests.at(-1)
    assert(prompt.includes(n+' 字'))
    assert(prompt.includes('150 字'))
    if (vote) assert(prompt.includes('投X号'))
    else assert(prompt.includes('警徽流') && prompt.includes('AI腔'))
    if (kind==='discussion') assert(prompt.includes('投票意向'))
  }
  assert.deepEqual(timeouts,[60000,60000,60000,60000])
})

test('按座位使用模型显示名，重名按座号区分，独立保留调用编号', async () => {
  const playerModels = ['a','b','c','b','d']
  const modelLabels = ['甲模型','乙模型','丙模型','乙模型','丁模型']
  const g = ww.setup({playerCount:5,playerModels,modelLabels,decide:()=>({action:'pass'})})
  assert.deepEqual(g.players.map(p=>p.name), ['甲模型','乙模型 · 2号','丙模型','乙模型 · 4号','丁模型'])
  assert.deepEqual(g.players.map(p=>p.model), playerModels)
  await step(g)
  await step(g)
  assert.deepEqual(new Set(g.log.filter(e=>e.type==='vote').map(e=>e.player)),new Set(g.players.map(p=>p.name)))
  const single = ww.setup({playerCount:5,model:'solo'})
  assert.equal(new Set(single.players.map(p=>p.name)).size,5)
  assert(single.players.every(p=>p.name.startsWith('solo')))
})

test('狼人杀用品牌简称，同品牌不同版本按座号区分', () => {
  const playerModels = [
    'gpt-6.2-sol', 'grok-4.20', 'deepseek-flash', 'claude-sonnet-5-6',
    'gemini-3.5-flash-lite', 'kimi-k3.1-pro', 'glm-4.7-flash',
    'doubao-seed-2-1-lite-260915', 'qwen4-max', 'xai/grok-4.3',
  ]
  const g = ww.setup({playerCount:10, playerModels})
  assert.deepEqual(g.players.map(p=>p.name), [
    'Chat GPT','Grok · 2号','DeepSeek','Claude','Gemini','Kimi','GLM','豆包','Qwen','Grok · 10号',
  ])
  assert.deepEqual(g.players.map(p=>p.model), playerModels)
})
