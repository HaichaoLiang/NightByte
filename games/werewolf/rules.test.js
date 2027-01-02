import { buildFrames, castMember, assignCast, situation, awards, subtitles } from '../../client/src/utils/wolfRecording.js'
import { monologue } from './monologue.js'
import { pauseGame, resumeGame } from '../../core/game-runner.js'
import { buildDigest, buildMemo, outputLimit, validateReply } from './prompts.js'
import { stopGame, getGameControl } from '../../core/game-runner.js'
import { askLLMSession } from '../../core/llm-client.js'
import { getGameSessions, clearGameSessions } from '../../core/session-manager.js'
import { decide as requestDecision } from './prompts.js'
import {setKeyLookup} from '../../core/llm-client.js'
import * as ww from './index.js'
import * as rules from './engine.js'
import {lineup} from './roles.js'
import { runGame } from '../../core/game-runner.js'
import assert from 'node:assert/strict'
import test from "node:test"

test('狼人杀按人数设置单局默认预算', () => {
  assert.equal(ww.defaultTokenBudget(), 2_000_000)
  assert.deepEqual([5,6,7,8,9,10,11,12].map(ww.defaultTokenBudget),
    [1,1,2,3,4,4,4,4].map(n => n * 1_000_000))
})

test('狼人杀默认保留最近 5 轮，支持手动覆盖', () => {
  assert.equal(ww.setup({ playerCount: 7 }).historyRounds, 5)
  assert.equal(ww.setup({ playerCount: 9, historyRounds: 2 }).historyRounds, 2)
})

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
    return Response.json({choices:[{message:{content:JSON.stringify({action:calls.length===4?'inspect':'pass',target:calls.length===4?1:0,message:'隐藏的狼队消息'})}}]})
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
  g.enableThoughts=true
  g.electMayor=false
  await step(g)
  await step(g)
  assert.equal(g.log.filter(e=>e.type==='discussion').length,2)
  assert.ok(buildFrames(g.log).find(e=>e.type==='explosion' && !e.cut)?.privateNote)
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
    if(t.kind==='vote') return {action:'pass'}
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
  const failed = await runGame(ww, {playerCount:5,maxRounds:1,decide:()=>{throw new Error('模拟不可用')}})
  assert.equal(failed.winReason,'max_rounds')
  assert(failed.log.some(e=>e.type==='model_pass'))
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
        thought:'疑'.repeat(119)+'🕵私密内容',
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
  const notes = g.log.filter(e=>e.type==='thought' && e.source==='thought')
  const speeches = g.log.filter(e=>Object.hasOwn(caps,e.type))
  assert.equal(notes.length,speeches.length)
  assert(notes.length > 0)
  assert(notes.every(e=>e.thought==='疑'.repeat(119)+'🕵'))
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
    const reasons = g.log.filter(e=>e.type==='vote_reason' && e.election===(kind==='mayor_vote'))
    assert.equal(reasons.length,kind==='vote'?7:5)
    assert(g.log.indexOf(reasons[0]) > g.log.findLastIndex(e=>e.type===kind))
    const votes = g.log.filter(e=>e.type===kind)
    assert.equal(votes.length,kind==='vote'?8:6)
    for (const e of votes) {
      const label = e.pick || e.target
      const seat = g.players.findIndex(p=>p.name===label)+1
      assert.equal(e.message,seat ? '投'+seat+'号' : '弃票')
      if (seat) assert.equal(reasons.find(r=>r.player===(e.voter || e.player)).message,'投'+seat+'号，'+'票'.repeat(50))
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
  g.enableThoughts=false
  await step(g)
  await step(g)
  assert.deepEqual(g.log.filter(e=>e.type==='discussion').map(e=>e.message.length),[300,161,1,120,160])
  assert(!g.log.some(e=>e.type==='thought'))
})

test('模拟模型收到对应场景上限、发言风格和私下计划要求，全部调用限时90秒', async t => {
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
    return Response.json({choices:[{message:{content:payload.messages.at(-1).content.includes('投X号') ? '{"action":"vote","target":2}' : '{"action":"speak","message":"我过。"}'}}]})
  })
  const game = fixture(7)
  game.enableThoughts = true
  for (const [kind,n] of Object.entries({discussion:300,campaign:350,last_words:300,pk:200,vote:50,mayor_vote:50})) {
    const vote = kind.endsWith('vote')
    await requestDecision(game,0,{kind,prompt:'请行动',actions:[vote?'vote':'speak'],targets:[1]})
    const prompt=requests.at(-1)
    assert(prompt.includes(n+' 字'))
    assert.match(prompt,/心理分析.*120 字.*公开信息.*不许编造.*复述 message.*系统提示词/)
    assert.match(prompt,/"analysis":\{"suspect":0,"trust":0,"plan":""\}/)
    if (vote) assert.match(prompt,/投X号.*第几轮.*无依据/)
    else {
      assert(prompt.includes('警徽流') && prompt.includes('AI腔'))
      assert.match(prompt,/点名回应.*具体观点/)
      assert.match(prompt,/thought 和 analysis.*一致.*改判理由/)
    }
    if (kind==='discussion') assert(prompt.includes('投票意向'))
  }
  assert.deepEqual(timeouts,Array(6).fill(90000))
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

test('夜刀带走最后一民且女巫同夜毒死最后一狼，先判清狼', async () => {
  const g = fixture(5, () => ({action:'pass'}))
  g.players[3].alive = false
  g.pending = rules.resolveNight(g,{target:4,poison:0})
  g.phase = 'day'
  await step(g)
  assert.equal(g.winner,'villager')
  assert(!g.players[0].alive && !g.players[4].alive)
})

test('毒掉最后一民、猎人开枪带走最后一狼，技能先于胜负', async () => {
  const g = fixture(7,(_,i,t)=>t.kind === 'shoot' ? {action:'shoot',target:1} : {action:'pass'})
  g.players[1].alive = false
  g.players[5].alive = false
  g.pending = rules.resolveNight(g,{target:4,poison:6})
  g.phase = 'day'
  await step(g)
  assert.equal(g.winner,'villager')
  assert(g.log.some(e=>e.type==='hunter_shot' && e.target===g.players[0].name))
})

test('女巫不能毒自己，空刀与守中使用相同提示', async () => {
  const clues = []
  for (const hit of [false,true]) {
    const g = fixture(10, (_,i,t)=>{
      if (t.kind==='guard') return {action:'guard',target:10}
      if (t.kind==='wolf' && hit) return {action:'kill',target:10}
      if (t.kind==='witch') {
        clues.push(t.prompt)
        assert(!t.targets.includes(i))
        return {action:'poison', target:i+1}
      }
      return {action:'pass'}
    })
    assert.throws(()=>rules.resolveNight(g,{poison:4}))
    await step(g)
    assert.equal(g.poison,true)
    assert.equal(g.pending.length,0)
  }
  assert.equal(clues.length,2)
  assert.equal(clues[0],clues[1])
  assert(clues[0].includes('没有可救目标'))
})

test('三人自投全平，PK 全弃票则无人出局',async () => {
  const g = fixture(5,(_,i,t)=>{
    if (t.kind==='vote') {
      assert(t.targets.includes(i))
      return g.log.some(e=>e.type==='runoff') ? {action:'pass'} : {action:'vote',target:i+1}
    }
    return {action:'pass'}
  })
  g.players[2].alive = g.players[4].alive = false
  g.phase = 'day'
  await step(g)
  assert.equal(g.log.filter(e=>e.type==='vote').length,6)
  assert.equal(g.log.filter(e=>e.type==='elimination').length,0)
  assert.equal(g.winner,null)
  assert(g.log.some(e=>e.type==='no_elimination'))
})

test('全体候选人演讲结束后统一确认退水，退水者也有选票',async () => {
  const g = fixture(8,(game,i,t)=>{
    if (t.kind==='mayor_candidacy' && i < 3) return {action:'run'}
    if (t.kind==='campaign') return {action:'speak',message:'我争取警徽。'}
    if (t.kind==='withdrawal') {
      assert.equal(game.log.filter(e=>e.type==='campaign').length,3)
      assert(!game.log.some(e=>e.type==='withdrawal'))
      return {action:i===2?'withdraw':'stay'}
    }
    if (t.kind==='mayor_vote') {
      assert(t.targets.every(j=>j<2))
      return {action:'vote',target:2}
    }
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert.equal(g.mayor,1)
  assert.equal(g.log.filter(e=>e.type==='withdrawal').length,3)
  assert.equal(g.log.filter(e=>e.type==='mayor_vote').length,6)
})

function mockChat(t, fetch) {
  setKeyLookup(()=>({api_key:'mock',base_url:'https://unit.invalid'}),()=> 'openai')
  t.after(()=>setKeyLookup(null,null))
  t.mock.method(globalThis,'fetch',fetch)
}

function result(content, input = 20, output = 5) {
  return Response.json({
    choices:[{message:{content}}],usage:{prompt_tokens:input,completion_tokens:output}
  })
}

test('非法 JSON 和非法目标都带原因重试，失败尝试计费且不污染后续会话', async t=>{
  const calls = []
  const replies = ['无效', '{"action":"vote","target":1}', '{"action":"vote","target":9}', '{"action":"vote","target":2}']
  mockChat(t,(_,opts)=>{
    const payload = JSON.parse(opts.body)
    calls.push(payload)
    return result(replies.shift())
  })
  const g = fixture(5)
  const task = {kind:'vote',actions:['vote','pass'],targets:[0,1],prompt:'投票'}
  const first = await requestDecision(g,0,task)
  const second = await requestDecision(g,0,task)
  assert.equal(first.target,1)
  assert.equal(second.target,2)
  assert.match(calls[1].messages.at(-1).content,/JSON/)
  assert.match(calls[3].messages.at(-1).content,/target.*不合法/)
  assert.deepEqual(calls.map(req=>req.messages.length),[2,2,4,4])
  const saved = Object.values(getGameSessions(g.id))[0]
  assert.equal(saved.tokens.calls,4)
  assert.equal(saved.messages.length,4)
  clearGameSessions(g.id)
})

test('挂起的请求每次90秒，两次超时后跳过该座位，下一座位仍可结束游戏', async t=>{
  const signals = []
  t.mock.method(AbortSignal,'timeout',ms=>{
    assert.equal(ms,90000)
    const c = new AbortController()
    setImmediate(()=>c.abort(new DOMException('timeout','TimeoutError')))
    return c.signal
  })
  let seat = 0
  mockChat(t,(_,opts)=>{
    signals.push(opts.signal)
    return new Promise(()=>{})
  })
  const g = await runGame(ww,{playerCount:5,decide:async (game,i,task)=>{
    if (!seat) {
      seat = i+1
      return requestDecision(game,i,task)
    }
    if (task.kind==='vote') return {action:'vote',target:seat}
    return {action:'pass'}
  }})
  assert.equal(signals.length,2)
  assert(signals.every(signal=>signal.aborted))
  assert.equal(g.winner,'villager')
  assert.equal(g.log.filter(e=>e.type==='model_pass').length,1)
})

test('stopGame 立即取消在途请求并执行一次服务清理', async t=>{
  let notify
  const started = new Promise(r=>{notify=r})
  let stopped = 0
  let gameId
  mockChat(t,(_,opts)=>{
    notify(opts.signal)
    return new Promise(()=>{})
  })
  const running = runGame(ww,{playerCount:5,onGameRef:g=>{gameId=g.id},onStop:()=>stopped++})
  const signal = await started
  stopGame(gameId)
  assert(signal.aborted)
  const g = await running
  assert.equal(stopped,1)
  assert.equal(g.winReason,'stopped_by_user')
  assert(!getGameControl(gameId))
  assert(!g.log.some(e=>e.type==='model_pass'))
})

test('预算按请求累计，80%只警告一次，到上限不再请求', async t=>{
  let calls = 0
  mockChat(t,()=>{ calls++; return result('{"action":"pass"}',15,5) })
  const events = []
  const g = await runGame(ww,{playerCount:9,tokenBudget:100,onEvent:e=>events.push(e)})
  assert.equal(calls,5)
  assert.equal(g.winReason,'token_budget')
  assert.equal(events.filter(e=>e.type==='budget_warning').length,1)
  assert.equal(events.find(e=>e.type==='budget_warning').used,80)
  assert.equal(events.at(-1).tokensUsed,100)
  assert(g.log.some(e=>e.type==='budget_exceeded'))
})

test('9人模拟局跑满15轮，旧记录只保留本座位摘要', async t=>{
  let maxMessages = 0
  mockChat(t,(_,opts)=>{
    const req = JSON.parse(opts.body)
    maxMessages = Math.max(maxMessages,req.messages.length)
    const action = req.messages.at(-1).content.includes('action 可选：inspect') ? 'inspect' : 'pass'
    const target = Number(req.messages[0].content.match(/(\d+) 号/)[1])===1 ? 2 : 1
    return result(JSON.stringify({action,target:action==='pass'?0:target}),10,8)
  })
  const g = await runGame(ww,{playerCount:9,historyRounds:2})
  assert.equal(g.round,15)
  assert.equal(g.winReason,'max_rounds')
  assert(!g.log.some(e=>e.type==='model_pass'))
  assert.equal(g.log.filter(e=>e.type==='dawn').length,15)
  assert(maxMessages <= 17)
  assert(Object.values(g.sessions).every(s=>s.summary.length && s.messages.length<=16))
})


test('按渠道模型 ID 分配推理输出空间，普通版本仍是 2048',()=>{
  for(const id of ['openai/gpt-6.2-sol','xai/grok-4.3-reasoning','custom-one/deepseek-v4','anthropic/claude-sonnet-5-6']){
    assert(outputLimit(id)>=4096)
  }
  for(const id of ['gemini-3.5-flash','xai/grok-4.3-non-reasoning','doubao-lite']){
    assert.equal(outputLimit(id),2048)
  }
})

test('预设自爆目标当夜出局，回放明确记录计划失效', async ()=>{
  const g=fixture(7,(_,i,t)=>{
    if(t.kind==='wolf') return {action:'kill',target:7,explodeAfter:7}
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert(g.log.some(e=>e.type==='explosion_expired' && e.message.includes('出局')))
  assert(!g.log.some(e=>e.type==='explosion'))
})

test('狼人投票阶段不能悄悄设置发言后自爆',async ()=>{
  const g=fixture(7,(_,i,t)=>{
    if(t.kind==='vote' && i===0) {
      assert.equal(t.canPlan,false)
      return {action:'pass',explodeAfter:3}
    }
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert(g.log.some(e=>e.type==='explosion_expired'))
  assert.equal(g.interrupts.size,0)
})


test('死亡名单中的警长猎人不能射击或移交给同夜已经死亡的座位',async ()=>{
  const checked=[]
  const g=fixture(8,(game,i,t)=>{
    if(t.kind==='shoot' || t.kind==='badge') {
      assert(!game.players[5].alive && !game.players[7].alive)
      assert(!t.targets.includes(5) && !t.targets.includes(7))
      checked.push(t.kind)
    }
    if(t.kind==='shoot') return {action:'shoot',target:1}
    if(t.kind==='badge') {
      assert(!t.targets.includes(0))
      return {action:'give',target:4}
    }
    return {action:'pass'}
  })
  g.mayor=5
  g.electMayor=false
  g.pending=rules.resolveNight(g,{target:5,poison:7})
  g.phase='day'
  await step(g)
  assert.deepEqual(checked,['shoot','badge'])
  assert.equal(g.mayor,3)
  assert(!g.players[0].alive)
})

test('两次解析失败后使用 pass 并清空待收记录，下一动作不重复发送', async t=>{
  const requests=[]
  mockChat(t,(_,opts)=>{
    requests.push(JSON.parse(opts.body).messages.at(-1).content)
    return result('not json')
  })
  const g=fixture(5)
  const actor=g.players[0]
  actor.inbox.push('私有狼队信息')
  g.history.push('一段已发送的发言')
  const task={kind:'wolf',actions:['kill','pass'],targets:[3,4],prompt:'请选择'}
  await assert.rejects(requestDecision(g,0,task))
  assert.equal(actor.inbox.length,0)
  assert.equal(actor.seen,1)
  await assert.rejects(requestDecision(g,0,task))
  assert.equal(requests.length,4)
  assert(requests[0].includes('私有狼队信息'))
  assert(!requests[2].includes('私有狼队信息') && !requests[2].includes('一段已发送的发言'))
  clearGameSessions(g.id)
})


test('接口只给推理没有正文时，即使推理能解析也是空回复，纠正一次后再行动',async t=>{
  let calls=0
  mockChat(t,(_,opts)=>{
    calls++
    if (calls===1) return Response.json({choices:[{message:{content:'',reasoning_content:'{"action":"vote","target":1}'}}]})
    assert(JSON.parse(opts.body).messages.at(-1).content.includes('正文'))
    return result('{"action":"vote","target":2}')
  })
  const g=fixture(5)
  const reply=await requestDecision(g,0,{kind:'vote', actions:['vote','pass'],targets:[0,1],prompt:'投票'})
  assert.equal(calls,2)
  assert.equal(reply.target,2)
  clearGameSessions(g.id)
})

test('收到超出预算的无效回复时立即停止，不再消耗第二次重试',async t=>{
  let calls=0
  mockChat(t,()=>{calls++;return result('bad',110,30)})
  const g=await runGame(ww,{playerCount:5,tokenBudget:100})
  assert.equal(calls,1)
  assert.equal(g.winReason,'token_budget')
  assert.equal(g.tokenUsage.calls,1)
  assert.equal(g.tokenUsage.input+g.tokenUsage.output,140)
})

test('退水阶段所有候选人退水则无人当选，直接进入天亮结算',async ()=>{
  const g=fixture(8,(_,i,t)=>{
    if(t.kind==='mayor_candidacy' && i<3) return {action:'run'}
    if(t.kind==='withdrawal') return {action:'withdraw'}
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert.equal(g.mayor,null)
  assert.equal(g.log.filter(e=>e.type==='withdrawal').length,3)
  assert(!g.log.some(e=>e.type==='mayor_vote'))
  assert(g.log.some(e=>e.type==='dawn'))
})


test('三人全部同票且加赛确有票时才按座号裁决',async ()=>{
  const g=fixture(5,(_,i,t)=>t.kind==='vote'?{action:'vote',target:i+1}:{action:'pass'})
  g.players[2].alive=g.players[4].alive=false
  g.phase='day'
  await step(g)
  assert.equal(g.log.filter(e=>e.type==='vote').length,6)
  assert.equal(g.winner,'villager')
  assert.equal(g.log.filter(e=>e.type==='elimination').length,1)
})

test('警选最后一狼自爆时先结算夜刀，猎人完成开枪后才判胜负',async ()=>{
  const g=fixture(7,(_,i,t)=>{
    if (t.kind==='mayor_candidacy' && i===0) return {action:'explode'}
    if (t.kind==='shoot') return {action:'shoot',target:7}
    return {action:'pass'}
  })
  g.players[1].alive=false
  g.electMayor=true
  g.phase='day'
  g.pending=[{index:4,cause:'wolf'}]
  await step(g)
  const stages=g.log.map(e=>e.type)
  assert(stages.indexOf('explosion')>=0)
  assert(stages.indexOf('dawn')>stages.indexOf('explosion'))
  assert(stages.indexOf('hunter_shot')>stages.indexOf('dawn'))
  assert(!g.players[0].alive && !g.players[4].alive && !g.players[6].alive)
  assert.equal(g.winner,'villager')
  assert.deepEqual(g.pending,[])
})

test('PK 发言前可取消自己的旧自爆计划，提示词给出完整 JSON 示例',async t=>{
  const g=fixture(7,(_,i,task)=>{
    if (task.kind==='vote' && i===2) g.interrupts.set(0,0)
    if (task.kind==='vote' && [2,3].includes(i)) return {action:'vote',target:i-1}
    if (i===0 && task.kind==='pk') {
      assert(task.canPlan)
      return requestDecision(g,i,task)
    }
    return {action:'pass'}
  })
  let prompt
  mockChat(t,(_,opts)=>{
    prompt=JSON.parse(opts.body).messages.at(-1).content
    return result('{"action":"speak","target":3,"cancelPlan":true,"message":"我改主意了。"}')
  })
  await step(g)
  await step(g)
  assert(prompt.includes('"cancelPlan":true'))
  assert(g.log.some(e=>e.type==='explosion_expired' && e.message.includes('取消')))
  assert(!g.log.some(e=>e.type==='explosion'))
  clearGameSessions(g.id)
})

test('散文、代码围栏、引号和嵌套花括号解析出首个动作，救人、发言和自爆忽略多余座号', async t=>{
  const answers = [
    '我有解药，今晚用掉。'+JSON.stringify({action:'save',target:7,message:'有个 } 符号',note:{n:1}})+' 好了。{"action":"pass"}',
    '分析完了。\n```json\n{"action":"speak","message":"我先过。","target":"无关"}\n```',
    '现在该爆了 {"action":"explode","target":999} 就这样',
  ]
  let calls=0
  mockChat(t,()=>result(answers[calls++]))
  const g=fixture(7)
  for(const action of ['save','speak','explode']){
    const reply=await requestDecision(g,0,{kind:'discussion',actions:['save','speak','pass'],targets:[],interrupt:true})
    assert.equal(reply.action,action)
    assert.equal(reply.target,0)
  }
  assert.equal(calls,3)
  clearGameSessions(g.id)
})

test('推理版本包含 Kimi K3、普通 Grok 和 Claude Opus/Haiku',()=>{
  for(const id of ['moonshot/kimi-k3','xai/grok-4.3','anthropic/claude-opus-4-6','claude-haiku-4-5']){
    assert.equal(outputLimit(id),6144)
  }
})


test('配置错误按渠道累计，第二次立即熔断，事件带渠道和模型、无密钥和响应原文',async t=>{
  for(const status of [401,403,404]){
    let calls=0
    const events=[]
    mockChat(t,()=>{
      calls++
      return Response.json({error:{message:'private-key-do-not-echo'}},{status,headers:{'retry-after':'0'}})
    })
    const g=await runGame(ww,{playerCount:5,model:'bad-route',onEvent:e=>events.push(e)})
    assert.equal(g.winReason,'provider_error')
    assert.equal(calls,2)
    assert.equal(g.tokenUsage.calls,2)
    assert.equal(g.tokenUsage.input,0)
    const event=events.find(e=>e.type==='provider_error')
    assert.equal(event.status,status)
    assert(event.message.includes('bad-route')&&event.message.includes('openai'))
    assert(!event.message.includes('private-key-do-not-echo'))
    assert.equal(events.at(-1).reason,'provider_error')
    t.mock.restoreAll()
  }
})

test('同一渠道成功请求重置错误次数，第二次连续报错才熔断', async t=>{
  const statuses = [401,200,403,401]
  const calls=[]
  setKeyLookup(p=>({api_key:'mock',base_url:'https://'+p+'.invalid/v1'}), id=>{
    const [provider_id,model_id]=id.split('/')
    return {provider_id,model_id}
  })
  t.after(()=>setKeyLookup(null,null))
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(new URL(url).hostname)
    const status=statuses.shift()
    if(status===200) return result('{"action":"pass"}')
    return Response.json({}, {status,headers:{'retry-after':'0'}})
  })
  const g=await runGame(ww,{playerCount:5,playerModels:Array(5).fill('route-b/test')})
  assert.deepEqual(calls,Array(4).fill('route-b.invalid'))
  assert.equal(g.winReason,'provider_error')
})

test('暂停期间挂起限流后的重试，继续后才发出第二次调用',async t=>{
  let calls=0,id
  let started
  const first=new Promise(r=>started=r)
  mockChat(t,async()=>{
    if (++calls===1) {
      pauseGame(id)
      started()
      return Response.json({error:{message:'rate limit'}},{status:429,headers:{'retry-after':'0'}})
    }
    return result('{"action":"pass"}',20,5)
  })
  const gamePromise=runGame(ww,{playerCount:5,tokenBudget:2500,onGameRef:g=>{id=g.id}})
  await first
  await new Promise(r=>setTimeout(r,500))
  assert.equal(calls,1)
  resumeGame(id)
  const completed=await gamePromise
  assert(calls>=2)
  assert.equal(completed.winReason,'token_budget')
})


test('同桌两个渠道分别第一次配置报错时不会误合并触发熔断', async t=>{
  const calls=[]
  const routes=['route-a','route-b']
  setKeyLookup(provider=>({api_key:'mock',base_url:'https://'+provider+'.invalid/v1'}),key=>{
    const [provider_id,model_id]=key.split('/')
    return {provider_id,model_id}
  })
  t.after(()=>setKeyLookup(null,null))
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(new URL(url).hostname)
    return Response.json({error:{message:'unauthorized'}},{status:401})
  })
  const g=await runGame(ww,{playerCount:5,decide:async (game,i,t)=>{
    if (calls.length) return {action:'pass'}
    for (const channel of routes) {
      await assert.rejects(askLLMSession({gameId:game.id,model:channel+'/same',systemPrompt:'test',userPrompt:'test',retries:0}),/401/)
    }
    return {action:'pass'}
  },maxRounds:1})
  assert.deepEqual(calls,['route-a.invalid','route-b.invalid'])
  assert.equal(g.winReason,'max_rounds')
  assert(!g.log.some(e=>e.type==='provider_error'))
})


test('未进入 PK 的狼也能在 PK 开始前取消旧计划',async ()=>{
  const g=fixture(7,(_,i,t)=>{
    if(t.kind==='discussion' && i===0) return {action:'speak',message:'听我说。'}
    if(t.kind==='discussion' && i===1) return {action:'speak',message:'我等一等。',explodeAfter:1}
    if(t.kind==='vote' && [2,3].includes(i)) return {action:'vote',target:i===2?1:5}
    if(t.kind==='pk_plan') return {action:'cancel',cancelPlan:true}
    return {action:'pass'}
  })
  await step(g)
  await step(g)
  assert(g.log.some(e=>e.type==='explosion_expired'&&e.message.includes('取消')))
  assert(!g.log.some(e=>e.type==='explosion'))
})


test('403 明确是并发限流时两次失败跳过，下一位仍能正常行动',async t=>{
  let calls=0
  mockChat(t,()=>{
    if (++calls<=2) return Response.json({error:{code:'concurrency_limit'}},{status:403,headers:{'retry-after':'0'}})
    return result('{"action":"pass"}',100,50)
  })
  const g=await runGame(ww,{playerCount:5,tokenBudget:3500})
  assert(calls>2)
  assert.equal(g.log.filter(e=>e.type==='model_pass'&&e.reason.includes('403')).length,1)
  assert.equal(g.winReason,'token_budget')
})

test('暂停时停止可以解除卡住的重试，防止下一次请求发送',async t=>{
  let n=0,id
  let paused
  const first=new Promise(resolve=>paused=resolve)
  mockChat(t,()=>{
    n++
    pauseGame(id)
    paused()
    return result('bad JSON')
  })
  const done=runGame(ww,{playerCount:5,onGameRef:g=>{id=g.id}})
  await first
  await new Promise(r=>setImmediate(r))
  assert.equal(n,1)
  stopGame(id)
  assert.equal((await done).winReason,'stopped_by_user')
  assert.equal(n,1)
})


test('首夜中毒的狼警选自爆：只结算一次，其他死者照常留遗言',async () => {
  const g = fixture(8,(_,i,task) => {
    if (task.kind === 'mayor_candidacy' && i === 0) return {action:'explode'}
    if (task.kind === 'last_words') return {action:'speak',message:'我走了。'}
    return {action:'pass'}
  })
  g.pending = [{index:0,cause:'poison'},{index:7,cause:'wolf'}]
  g.phase = 'day'
  await step(g)
  assert.equal(g.log.filter(e=>e.type==='explosion').length,1)
  assert.deepEqual(g.log.find(e=>e.type==='dawn').deaths,[{name:g.players[7].name}])
  assert.deepEqual(g.log.filter(e=>e.type==='last_words').map(e=>e.player),[g.players[7].name])
  assert(!g.players[0].alive && !g.players[7].alive)
})

test('上警时跳过空独白与拒答，不公开行动理由，保留有效独白',async () => {
  const g = fixture(8,(_,i,t) => {
    if (t.kind !== 'mayor_candidacy') return {action:'pass'}
    if (i===0) return {action:'pass',thought:'   ',message:'我不上警，先听听警上的发言。'}
    if (i===1) return {action:'run',thought:'先争取警徽。'}
    if (i===2) return {action:'pass',thought:'不提供私下分析。',message:'我不上警。'}
    return {action:'pass'}
  })
  g.enableThoughts = true
  g.phase = 'day'
  await step(g)
  const notes = g.log.filter(e=>e.type==='thought')
  assert.deepEqual(notes.map(e=>e.thought),['先争取警徽。'])
  assert(!JSON.stringify(g.log).includes('不提供私下分析'))
  assert(!g.history.some(line=>line.includes('先听听警上')))
})

test('狼警长可按方向示例取消计划，非计划阶段忽略回显，散文残缺仍能恢复 JSON',async t=>{
  const g = fixture(8)
  let calls = 0
  mockChat(t,(_,opts)=>{
    const prompt = JSON.parse(opts.body).messages.at(-1).content
    if (++calls === 1) {
      const example = prompt.split('取消示例：')[1].split('\n')[0]
      assert.equal(JSON.parse(example).action,'left')
      return result('前文{ "未闭合 '+example)
    }
    return result('分析{没写完 {"action":"pass","explodeAfter":"旧计划","cancelPlan":true}')
  })
  const direction = await requestDecision(g,0,{kind:'direction',actions:['left','right'],targets:[],canPlan:true})
  assert.equal(direction.action,'left')
  assert.equal(direction.cancelPlan,true)
  const vote = await requestDecision(g,0,{kind:'vote',actions:['vote','pass'],targets:[1],canPlan:false})
  assert.equal(vote.action,'pass')
  assert.equal(vote.explodeAfter,undefined)
  assert.equal(vote.cancelPlan,undefined)
  assert.equal(calls,2)
  clearGameSessions(g.id)
})

test('401 与临时网关错误交替仍熔断，第二次致命错误优先于预算',async t=>{
  const codes = [401,500,401]
  mockChat(t,()=>Response.json(codes.length===1 ? {usage:{prompt_tokens:50000}} : {},
    {status:codes.shift(),headers:{'retry-after':'0'}}))
  const g = await runGame(ww,{playerCount:5,tokenBudget:30000})
  assert.equal(g.winReason,'provider_error')
  assert.equal(g.tokenUsage.calls,3)
  assert(g.tokenUsage.input>=50000)
  assert(!g.log.some(e=>e.type==='budget_exceeded'))
})

test('400 和 422 的 model_not_found 触发熔断，拒绝请求不估扣输入',async t=>{
  for (const status of [400,422]) {
    mockChat(t,()=>Response.json({error:{code:'model_not_found'}},{status}))
    const g=await runGame(ww,{playerCount:5,tokenBudget:1})
    assert.equal(g.winReason,'provider_error')
    assert.equal(g.providerError.status,status)
    assert.equal(g.tokenUsage.input,0)
    assert.equal(g.tokenUsage.calls,2)
    t.mock.restoreAll()
  }
})

test('未配置密钥不发送、不扣预算，单独提示配置问题',async t=>{
  setKeyLookup(()=>null,()=> 'empty-test-channel')
  t.after(()=>setKeyLookup(null,null))
  let calls=0
  t.mock.method(globalThis,'fetch',async()=>{ calls++; throw Error('unexpected') })
  const g=await runGame(ww,{playerCount:5,tokenBudget:1})
  assert.equal(calls,0)
  assert.equal(g.tokenUsage.calls,0)
  assert.equal(g.winReason,'provider_error')
  assert.match(g.providerError.message,/未配置密钥/)
  assert(!g.providerError.message.includes('401'))
})

test('暂停取消在途调用，忽略迟到用量，恢复后原样重发且只记一次',async t=>{
  let id, signal, finish, notify
  const calls=[],events=[]
  const started = new Promise(resolve=>notify=resolve)
  mockChat(t,(_,opts)=>{
    calls.push(opts.body)
    if (calls.length===1) {
      signal = opts.signal
      notify()
      return new Promise(resolve=>finish=resolve)
    }
    return result('{"action":"pass"}',20,5)
  })
  const running=runGame(ww,{playerCount:5,tokenBudget:25,onGameRef:g=>{id=g.id},onEvent:e=>events.push(e)})
  await started
  pauseGame(id)
  pauseGame(id)
  assert(signal.aborted)
  finish(result('{"action":"pass"}',50000,10))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,1)
  assert.equal(events.at(-1).type,'game_paused')
  resumeGame(id)
  const g = await running
  assert.deepEqual(calls,[calls[0],calls[0]])
  assert.equal(g.tokenUsage.calls,1)
  assert.equal(g.tokenUsage.input,20)
  assert.equal(g.winReason,'token_budget')
  assert.deepEqual(events.filter(e=>/^game_(paused|resumed)$/.test(e.type)).map(e=>e.type),['game_paused','game_resumed'])
})


test('同渠道穿插限流、非法 JSON 后仍保留致命计数',async t=>{
  let calls=0
  mockChat(t,()=>{
    calls++
    if (calls===2) return Response.json({}, {status:429,headers:{'retry-after':'0'}})
    if (calls===3) return result('未按格式回答')
    return Response.json({usage:{}},{status:401})
  })
  const g=await runGame(ww,{playerCount:5})
  assert.equal(calls,4)
  assert.equal(g.winReason,'provider_error')
})


test('自爆与猎人开枪前的兜底不透露动作或目标', async () => {
  for (const kind of ['mayor_candidacy','shoot']) {
    const g=fixture(8,(_,i,task)=>{
      if (kind==='mayor_candidacy' && task.kind===kind && i===0) return {action:'explode',message:'我要自爆'}
      if (kind==='shoot' && task.kind==='shoot') return {action:'shoot',target:1,message:'我要带走1号'}
      return {action:'pass'}
    })
    g.enableThoughts=true
    g.phase='day'
    if (kind==='shoot') {
      g.electMayor=false
      g.pending=[{index:g.players.findIndex(p=>p.role==='hunter'),cause:'wolf'}]
    }
    await step(g)
    const idx=g.log.findIndex(e=>e.type===(kind==='shoot'?'hunter_shot':'explosion'))
    assert(idx>0)
    assert.equal(g.log[idx-1].thought,'正在做决定。')
    assert(!JSON.stringify(g.log.slice(0,idx)).includes('我要'))
  }
})

test('秘密投票先展示所有票型，再显示理由和真实分析；中途自爆丢弃全部暂存',async ()=>{
  for (const interrupt of [false,true]) {
    const g=fixture(7,(_,i,task)=>{
      if(task.kind!=='vote') return {action:'pass'}
      if (interrupt && i===1) return {action:'explode',message:'我要自爆'}
      return {action:'vote',target:5,message:'投5号，票型可疑',thought:'秘密分析'+i}
    })
    g.enableThoughts=true
    g.phase='day'
    await step(g)
    const last=g.log.findLastIndex(e=>e.type==='vote')
    const first=g.log.findIndex(e=>e.type==='vote_reason')
    if (interrupt) {
      assert(g.log.some(e=>e.type==='explosion'))
      assert.equal(last,-1)
      assert.equal(first,-1)
    } else {
      assert(last>=0 && first>last)
      assert.equal(g.log[first].privateNote,'秘密分析0')
      assert(!g.history.some(line=>line.includes('秘密分析')))
    }
    assert(!/秘密分析|票型可疑/.test(JSON.stringify(interrupt ? g.log : g.log.slice(0,last+1))))
  }
})

test('忽略无动作和当前阶段非法的对象，直接采用后面的合法 JSON',async t=>{
  let calls=0
  mockChat(t,()=>{
    calls++
    return result('参考 {"note":1} 示例 {"action":"kill","target":1} 决定 {"action":"vote","target":2}')
  })
  const g=fixture(7)
  const reply=await requestDecision(g,0,{kind:'vote',actions:['pass','vote'],targets:[1]})
  assert.equal(reply.action,'vote')
  assert.equal(reply.target,2)
  assert.equal(calls,1)
  clearGameSessions(g.id)
})

test('400/422 常见网关模型错误文案在第二次熔断',async t=>{
  for (const message of ['model does not exist','model moonshot/v3 does not exist','UNKNOWN MODEL','Model not found','Invalid Model','No Such Model']) {
    let calls=0
    mockChat(t,()=>Response.json({error:{message}},{status:++calls===1?400:422}))
    const g=await runGame(ww,{playerCount:5})
    assert.equal(calls,2)
    assert.equal(g.winReason,'provider_error')
    t.mock.restoreAll()
  }
})

test('429 退避途中暂停，中断长等待，恢复即发起待重试请求', {timeout:3000},async t=>{
  let id, calls=0, sent
  const started=new Promise(resolve=>sent=resolve)
  mockChat(t,()=>{
    if (++calls===1) {
      sent()
      return Response.json({},{status:429,headers:{'retry-after':'60'}})
    }
    return result('{"action":"pass"}',5000,2)
  })
  const running=runGame(ww,{playerCount:5,tokenBudget:4000,onGameRef:g=>{id=g.id}})
  t.after(()=>stopGame(id))
  await started
  await new Promise(resolve=>setImmediate(resolve))
  pauseGame(id)
  await new Promise(resolve=>setImmediate(resolve))
  assert(getGameControl(id).resumePromise)
  assert.equal(calls,1)
  resumeGame(id)
  assert.equal((await running).winReason,'token_budget')
  assert.equal(calls,2)
})


test('SDK 深层错误可识别模型不存在，普通参数错误不会被熔断',async t=>{
  let calls=0
  mockChat(t,()=>{
    if (++calls<=2) throw Object.assign(new Error('SDK error'),{status:422,response:{data:{error:{message:'invalid argument'}}}})
    throw Object.assign(new Error('SDK error'),{status:400,error:{error:{message:'Unknown Model'}}})
  })
  const g=await runGame(ww,{playerCount:5})
  assert.equal(calls,4)
  assert.equal(g.winReason,'provider_error')
  assert.equal(g.providerError.status,400)
})


test('角色独白过滤中英文拒答，保留玩家正常的保密台词',()=>{
  for (const note of [null, '', '  ', '不提供私下分析。', '抱歉，我不能分享我的内部推理。',
    ' 无法提供 **思维链**。', '我无法回答。', 'I can’t provide private reasoning.']) {
    assert.equal(monologue(note),'')
  }
  assert.equal(monologue(' 我不能透露身份，先听听他们怎么聊。 '),'我不能透露身份，先听听他们怎么聊。')
})

test('投票独白拒答时仍保留票型和正常投票理由', async ()=>{
  const g=fixture(7,(_,i,t)=>t.kind==='vote'
    ? {action:'vote',target:5,message:'投5号，发言矛盾',thought:'我无法提供私下分析。'}
    : {action:'pass'})
  g.enableThoughts=true
  g.phase='day'
  await step(g)
  assert.equal(g.log.filter(e=>e.type==='vote').length,7)
  const reason=g.log.find(e=>e.type==='vote_reason')
  assert.equal(reason.privateNote,'')
  assert.equal(reason.message,'投5号，发言矛盾')
})

test('独白提示面向观众，拒答不重试或丢失狼人行动',async t=>{
  let calls=0,prompt
  mockChat(t,(_,opts)=>{
    calls++
    prompt=JSON.parse(opts.body).messages.at(-1).content
    return result(JSON.stringify({action:'kill',target:4,thought:'不提供私下分析。',message:'我建议首刀4号。'}))
  })
  const g=fixture(7,(game,i,task)=>i===0 && task.kind==='wolf'
    ? requestDecision(game,i,task) : {action:'pass'})
  g.enableThoughts=true
  await step(g)
  assert.equal(calls,1)
  assert.match(prompt,/观众.*心理分析.*第一人称/)
  assert(g.log.some(e=>e.type==='wolf_chat' && e.message==='我建议首刀4号。'))
  assert(!g.log.some(e=>e.type==='thought'))
  clearGameSessions(g.id)
})


test('观战：空白、历史拒答、普通中性独白不占帧，真实心理分析单独展示且不重复',()=>{
  const frames=buildFrames([
    {type:'thought',player:'A',thought:' '},
    {type:'thought',player:'B',thought:'不提供私下分析。'},
    {type:'thought',player:'C',thought:'正在做决定。',source:'neutral'},
    {type:'thought',player:'D',kind:'mayor_candidacy',thought:'紧'.repeat(119)+'🐺超长'},
    ...['A','B','C','D'].map(player=>({type:'mayor_candidacy',player})),
    {type:'thought',player:'A',source:'neutral',thought:'正在做决定。'},
    {type:'explosion',player:'A'},
  ])
  assert.equal(frames.length,7)
  assert.equal(frames[0].thought,'紧'.repeat(119)+'🐺')
  assert.equal(frames[0].duration,15000)
  assert(frames.slice(1,5).every(e=>!e.privateNote))
  assert.equal(frames[5].cut,'自爆')
  assert.equal(frames[6].privateNote,'正在做决定。')
})

test('观战：查验、药品、警徽与阵亡只按已经播放的事件计算',()=>{
  const frames=buildFrames([
    {type:'night_start',round:2},{type:'witch_decision',saved:true},
    {type:'seer_action',target:'A',result:'werewolf'},
    {type:'dawn',deaths:[{name:'B'}]},
    {type:'mayor_elected',player:'C'},{type:'witch_decision',killTarget:'A'},
    {type:'hunter_shot',player:'B',target:'C'},{type:'mayor_successor',from:'C',to:'D'},
  ])
  const before=situation(frames.slice(0,2))
  assert(before.night && !before.antidote && before.poison)
  assert.equal(before.dead.size,0)
  assert.equal(before.checks.length,0)
  const after=situation(frames)
  assert(!after.night && !after.poison)
  assert.deepEqual([...after.dead],['B','C'])
  assert.equal(after.mayor,'D')
  assert.deepEqual(after.checks,[{name:'A',wolf:true}])
  assert.deepEqual(frames.filter(f=>f.cut).map(e=>e.cut),['入夜','天亮','开枪'])
})

test('观战：九个模型换座后人物和颜色稳定，关键词标记可无损拼回原文',()=>{
  const players=['claude','deepseek','gemini','kimi','gpt-5','grok','glm','doubao','qwen'].map(model=>({name:model,model:'route/'+model}))
  const seats=players.map(castMember)
  assert.equal(new Set(seats.map(p=>p.color)).size,9)
  assert.equal(new Set(seats.map(p=>p.style['--x']+p.style['--y'])).size,9)
  players.forEach((p,i)=>assert.deepEqual(castMember(p,8-i).style,seats[i].style))
  const message='查杀、金水、自爆、悍跳、表水、抗推、倒钩、冲锋、警徽流、退水、银水、聊爆。'
  const parts=subtitles(message)
  assert.equal(parts.filter(t=>t.color).length,12)
  assert.equal(parts.map(t=>t.word).join(''),message)
})

test('观战：奖项按发言字数、实际票数、阵营和实际开枪计算，剪辑帧不重复计分',()=>{
  const players=[{name:'A',role:'hunter'},{name:'B',role:'werewolf'},{name:'C',role:'villager'}]
  const events=[
    {type:'discussion',player:'C',message:'我先听。'},
    {type:'vote',player:'B',target:'B',weight:1.5},
    {type:'vote',player:'C',target:'A',weight:1},
    {type:'hunter_shot',player:'A',target:'B'},
  ]
  const list=awards(buildFrames(events),players,'villager')
  assert.deepEqual(list.map(([,p])=>p.name),['A','C','C','A'])
  assert.equal(list[0][1].score,3)
  assert.equal(list[3][1].heat,1)
})

test('回放按公布时间更新死讯、警选和失效独白',()=>{
  const frames=buildFrames([
    {type:'thought',player:'A',kind:'wolf',thought:'等他发完言再动手。'},
    {type:'explosion_expired',player:'A'},
    {type:'explosion',player:'A'},
    {type:'dawn',deaths:[{name:'B'}]},
  ])
  assert.equal(frames.find(e=>e.type==='explosion' && !e.cut).privateNote,'')
  assert.ok(!situation(frames.slice(0,-1)).dead.has('B'))
  assert.ok(situation(frames).dead.has('B'))
  const pk={type:'runoff',tied:['A','B']}
  assert.deepEqual(situation([pk,{type:'mayor_elected',player:'A'}]).tied,[])
  assert.deepEqual(situation([pk,{type:'narrator',message:'无人当选，警徽流失。'}]).tied,[])
})

test('自刀被救不加分，密谈和投票理由计字，自投不计热度',()=>{
  const seats=[{name:'A',role:'witch'},{name:'B',role:'werewolf'},{name:'C',role:'villager'}]
  const [best,,loud,heat]=awards([
    {type:'witch_decision',witch:'A',wolfTarget:'B',saved:true},
    {type:'vote',player:'C',target:'B',weight:1.5},
    {type:'vote',player:'B',target:'B'},
    {type:'discussion',player:'A',message:'发言。'},
    {type:'wolf_chat',player:'B',message:'密谈'},
    {type:'vote_reason',player:'B',message:'理由'},
  ],seats,'villager')
  assert.equal(best[1].name,'C')
  assert.equal(loud[2],'4 字')
  assert.equal(heat[2],'1 票')
})

test('同品牌版本可区分，自定义模型按完整前缀识别并独立分配造型',()=>{
  const models=['claude-sonnet-4','claude-opus-4','google/gemma','prefixxai',...Array.from({length:8},(_,i)=>'custom-'+i)]
  const [sonnet,opus,...rest]=assignCast(models.map(model=>({name:model,model})))
  assert.equal(sonnet.label,'SONNET')
  assert.equal(opus.label,'OPUS')
  assert.notEqual(rest[0].label,'GEMINI')
  assert.notEqual(rest[1].label,'GROK')
  assert.equal(new Set(rest.map(p=>p.color)).size,rest.length)
  assert.equal(new Set(rest.map(p=>p.style['--x']+','+p.style['--y'])).size,rest.length)
})

test('MVP 零分时按发言字数展示，得分时仍展示分数',()=>{
  const seats=[{name:'A',party:'villager'},{name:'B',party:'villager'},{name:'C',role:'werewolf'}]
  const speech=[{type:'discussion',player:'A',message:'过。'},{type:'discussion',player:'B',message:'我先表水。'}]
  const [,best,metric]=awards(speech,seats,'villager')[0]
  assert.equal(best.name,'B')
  assert.equal(metric,'5 字')
  assert.doesNotMatch(metric,/0 分/)
  const [,scorer,points]=awards([...speech,{type:'vote',player:'A',target:'C'}],seats,'villager')[0]
  assert.equal(scorer.name,'A')
  assert.equal(points,'1 分')
})

test('同桌同系列按小版本区分，单独系列保留短名',()=>{
  const models=['anthropic/claude-sonnet-4-5','claude-sonnet-4-6','claude-opus-4-6']
  const cast=assignCast(models.map(model=>({model,name:model})))
  assert.deepEqual(cast.map(p=>p.label),['SONNET 4.5','SONNET 4.6','OPUS'])
})

test('GLM 限流记录每次渠道错误，重试成功也可追查，录制跳过诊断帧', async t=>{
  let calls=0
  setKeyLookup(()=>({api_key:'test-key',base_url:'https://unit.invalid'}),()=> 'zhipu')
  t.after(()=>setKeyLookup(null,null))
  t.mock.method(globalThis,'fetch',async()=>{
    if (++calls<=3) return Response.json({
      error:{code:1302,message:'当前并发过高，请降低请求频率。'},
    },{status:429,headers:{'retry-after':'0','x-request-id':'glm-'+calls}})
    return result('{"action":"pass"}',4000,50)
  })
  const game=await runGame(ww,{playerCount:5,model:'glm-4.7-flash',tokenBudget:3500})
  const failures=game.log.filter(e=>e.type==='provider_attempt_error')
  assert.deepEqual(failures.map(e=>e.attempt),[1,2,1])
  assert.deepEqual(failures.map(e=>e.requestId),['glm-1','glm-2','glm-3'])
  assert.equal(failures[0].provider,'zhipu')
  assert.equal(failures[0].retryAfter,'0')
  assert.equal(failures[0].status,429)
  const skipped=game.log.filter(e=>e.type==='model_pass')
  assert.equal(skipped.length,1)
  assert.equal(skipped[0].providerCode,'1302')
  assert.equal(skipped[0].providerMessage,'当前并发过高，请降低请求频率。')
  assert(!buildFrames(game.log).some(e=>e.type==='provider_attempt_error'))
})


test('观众分析字段宽容解析，不参与动作校验',()=>{
  const parse=analysis=>validateReply(JSON.stringify({action:'speak',message:'站边2号',analysis}),
    {actions:['speak'],playerCount:5})
  const empty={suspect:0,trust:0,plan:''}
  for (const value of [undefined,null,[],true,'123',{suspect:'2'},{suspect:-1},{trust:3.5},{suspect:6,trust:1},{plan:[],trust:1}]) {
    assert.deepEqual(parse(value).analysis,empty)
  }
  assert.deepEqual(parse({suspect:5,trust:1,plan:'🐺'.repeat(40)}).analysis,{suspect:5,trust:1,plan:'🐺'.repeat(30)})
  assert.deepEqual(parse({suspect:3,plan:'无法提供私下分析。'}).analysis,{...empty,suspect:3})
  assert.throws(()=>validateReply('{"action":"bad","analysis":{"action":"pass"}}',{actions:['pass']}))
  assert.equal(outputLimit('glm-5.4'),6144)
  assert.equal(outputLimit('zhipu/glm-5'),6144)
  assert.equal(outputLimit('glm-4.7-flash'),2048)
  assert.equal(outputLimit('deepseek-reasoner'),6144)
})

test('只模拟 HTTP 的脚本局：观众心理分析和计划不回传给任何席位',async t=>{
  const bodies=[]
  let game
  mockChat(t,(_,opts)=>{
    const body=JSON.parse(opts.body)
    bodies.push(body)
    const prompt=body.messages.at(-1).content
    const actions=prompt.split('action 可选：').at(-1).split('。')[0].split(' / ')
    const action=['vote','speak','pass'].find(a=>actions.includes(a)) || actions[0]
    const target=action==='vote' ? game.players.findIndex(p=>rules.isWolf(p.role))+1 : action==='inspect' ? Number(prompt.match(/合法编号：(\d+)/)[1]) : 0
    return result(JSON.stringify({action,target,message:target?'投'+target+'号，首轮没有回应':'这轮看票型。',
      thought:'专属观众甲'+bodies.length,analysis:{suspect:2,trust:1,plan:'专属观众乙'+bodies.length}}))
  })
  const events=[]
  await runGame(ww,{playerCount:5,model:'gpt-5',maxRounds:3,onGameRef:g=>{game=g},onEvent:e=>events.push(e)})
  assert(game.enableThoughts)
  assert(ww.isOver(game))
  assert.equal(events.filter(e=>e.type==='discussion').length,5)
  assert(events.some(e=>e.type==='thought' && e.thought.includes('专属观众甲')))
  assert(events.some(e=>e.type==='analysis' && e.kind==='discussion' && e.plan.includes('专属观众乙')))
  assert(!events.some(e=>e.type==='model_pass'))
  assert.equal(events.filter(e=>e.type==='analysis').length,bodies.length)
  assert(bodies.some(b=>b.messages.some(m=>m.role==='assistant')))
  for (const body of bodies) {
    assert(!JSON.stringify(body).includes('专属观众'))
    for (const m of body.messages.filter(m=>m.role==='assistant')) {
      assert(!/thought|analysis/.test(m.content))
    }
  }
  assert(!game.history.join('').includes('专属观众'))
  assert(!JSON.stringify(getGameSessions(game.id)).includes('专属观众'))
  assert(game.log.some(e=>e.type==='analysis'))
  clearGameSessions(game.id)
})

test('发言关系按决策关联，投票时锁定判断，PK 后取最新发言且跨轮清空',()=>{
  const player='A'
  const speech=(kind,suspect)=>[
    {type:'analysis',kind,player,suspect,trust:1,plan:'观察票型'},
    {type:kind,player,message:'看票型。'},
  ]
  const ballot=target=>[{type:'vote',player,target},{type:'vote_reason',player,message:'理由'}]
  const events=[
    {type:'game_start',players:['A','B','C'].map(name=>({name}))},
    {type:'thought',player,kind:'seer',thought:'我信B。'},
    ...speech('discussion',2),{type:'analysis',kind:'vote',player,suspect:3},...ballot('B'),
    ...speech('pk',3),...ballot('B'),...ballot('C'),
    {type:'discussion',player},...ballot('B'),
    ...speech('discussion',0),...ballot('C'),
    ...speech('discussion',3),{type:'night_start',round:2},...ballot('C'),
  ]
  const frames=buildFrames(events)
  assert.equal(frames[1].duration,2500)
  assert.deepEqual(frames[2].analysis,{suspect:2,trust:1,plan:'观察票型'})
  assert(!frames.some(e=>e.type==='analysis'))
  assert.deepEqual(frames.filter(e=>e.type==='vote_reason').map(e=>e.consistency),
    ['match','flip','match','unknown','unknown','unknown'])
  assert(!events.some(e=>e.consistency))
})


test('关闭心理分析时省略观众格式并忽略模型主动返回的分析',async t=>{
  const game=fixture(5)
  game.enableThoughts=false
  const bodies=[]
  mockChat(t,(_,opts)=>{
    bodies.push(JSON.parse(opts.body))
    return result(JSON.stringify({action:'pass',thought:'只给观众',analysis:{suspect:3,trust:1,plan:'只给观众'}}))
  })
  await step(game)
  assert(bodies.length)
  assert(!bodies.some(body=>/只给观众|心理分析|"thought"|"analysis"/.test(JSON.stringify(body.messages))))
  assert(!game.log.some(e=>['thought','analysis'].includes(e.type)))
  clearGameSessions(game.id)
})

test('有怀疑对象时弃票和非法座号不显示改票，投票理由与票面一致',()=>{
  const player='A'
  for (const target of ['弃票','',NaN,0,1.5,4,'9号']) {
    const frames=buildFrames([
      {type:'game_start',players:['A','B','C'].map(name=>({name}))},
      {type:'analysis',kind:'discussion',player,suspect:2},
      {type:'discussion',player,message:'怀疑2号'},
      {type:'vote',player,target},
      {type:'vote_reason',player,message:'证据不足，我弃票。'},
      {type:'mayor_vote',voter:player,pick:target},
      {type:'vote_reason',player,election:true,privateNote:'先观察。'},
    ])
    assert.deepEqual(frames.slice(-4).map(e=>e.consistency),Array(4).fill('unknown'))
  }
})


test('局势板与分席备忘只取白名单字段，首夜待公布死者不提前出局',()=>{
  const g=fixture(9)
  assert.equal(buildDigest(g),'')
  assert.equal(buildMemo(g,0),'')
  const [a,b,c,d,e,f,,j]=g.players.map(p=>p.name)
  const secret='观众或夜间标记'
  const add=(type,data)=>g.log.push({type,round:1,...data})
  add('game_start',{players:g.players.map(p=>({name:p.name,role:secret}))})
  for(const type of ['wolf_action','guard_action','witch_decision','seer_action','analysis','thought']) {
    add(type,{player:a,target:b,message:secret,plan:secret,thought:secret,role:secret})
  }
  g.players[1].alive=false
  g.pending=[{index:1,cause:'poison'}]
  g.players[0].inbox.push(secret)
  assert.equal(buildDigest(g),'')
  add('mayor_vote',{voter:a,pick:c})
  add('mayor_vote',{voter:b,pick:'弃票'})
  add('mayor_elected',{player:c})
  assert.match(buildDigest(g),/存活：1、2、3/)
  add('dawn',{deaths:[{name:b,role:secret,cause:secret}]})
  add('discussion',{player:a,stance:'attack',message:'投9号'})
  add('discussion',{player:c,stance:'defense',message:'投8号'})
  add('vote',{player:c,target:d,weight:1.5})
  add('vote_reason',{player:c,message:'公开理由',privateNote:secret})
  add('elimination',{player:d,role:secret})
  add('hunter_shot',{player:d,target:e})
  add('explosion',{player:f})
  g.round=2
  g.phase='day'
  const original=JSON.stringify(g.log)
  const board=buildDigest(g)
  assert.match(board,/第2轮.*白天/)
  assert.match(board,/警长：3号/)
  assert.match(board,/1号→3号.*2号→弃票/)
  assert.match(board,/3号→4号（警长票）/)
  assert.match(board,/2号（第1轮夜里出局）.*4号（第1轮放逐）.*5号（第1轮枪杀）.*6号（第1轮自爆）/)
  assert.match(buildMemo(g,0),/进攻/)
  assert(!buildMemo(g,0).includes('9号'))
  assert.match(buildMemo(g,2),/现任警长.*当选警长.*4号.*防守/s)
  assert.match(buildMemo(g,3),/开枪/)
  assert.equal(buildMemo(g,6),'')
  assert(![board,...g.players.map((_,i)=>buildMemo(g,i))].join('').includes(secret))
  assert.equal(JSON.stringify(g.log),original)
  assert(!g.history.length)
  add('mayor_successor',{from:c,to:j})
  assert.match(buildMemo(g,7),/现任警长/)
  add('mayor_successor',{from:j,to:null})
  assert.match(buildDigest(g),/无警长/)
})

test('仅纠正确定的轮次、引用和出局事实，放行假设、否定、引用及模糊描述',()=>{
  const task={round:2,playerCount:7,actions:['speak'],kind:'discussion',
    deadSeats:new Map([[2,1]]),speechIndex:new Map([[1,new Set([1,2])]])}
  const check=(message,opts={})=>validateReply(JSON.stringify({action:'speak',message}),{...task,...opts})
  for (const message of ['我投1号，3号在第1轮说过他保我','第3轮我投了他','第零轮我查过了','第 0 轮','3号在第1轮说他是好人','三号在第一轮发言','3号在第1轮表示赞同',
    '3号已经出局','3号死了','3号出局了','2号还活着','2号还在场']) {
    assert.throws(()=>check(message),e=>!!e.correction,message)
    assert.equal(check(message,{enableFactCheck:false}).message,message)
  }
  for (const message of ['2号说过3号在第1轮支持他','3号已经出局了吧','就算3号死了也要继续','如果3号已经出局，我就改票','要是3号死了呢','3号出局了的话，我再说','3号没有出局',
    '2号并非还活着','他说3号出局了','他声称2号还活着','“3号死了”','3号已经出局了吗？','假设第4轮还平票',
    '1号在第1轮说过这事','2号在第1轮发言','X号在第1轮表示赞同','3号在第N轮说过','3号还活着','2号已经出局','第2轮我弃票']) {
    assert.equal(check(message).message,message)
  }
  assert.throws(()=>validateReply('{"action":"vote","target":1,"message":"投1号，第3轮跟票"}',
    {...task,actions:['vote'],kind:'vote',targets:[0]}),/第3轮/)
})

test('真实 HTTP 请求逐座隔离公开记录，两个开关一起关闭时恢复原提示',async t=>{
  const g=fixture(5)
  const [a,b]=g.players.map(p=>p.name)
  g.log.push({type:'discussion',player:a,round:1,stance:'attack',message:'公开信息'},
    {type:'vote',player:a,target:b,round:1},{type:'vote',player:b,target:a,round:1},
    {type:'vote_reason',player:a,privateNote:'秘密标记',message:'理由',round:1},
    {type:'analysis',player:b,plan:'秘密标记'},{type:'thought',player:a,thought:'秘密标记'})
  const bodies=[]
  mockChat(t,(_,opts)=>{
    bodies.push(JSON.parse(opts.body))
    return result(JSON.stringify({action:'speak',message:bodies.length===3?'第9轮我投了2号':'我信2号。',thought:'秘密标记',analysis:{plan:'秘密标记'}}))
  })
  const task={kind:'discussion',actions:['speak'],targets:[],prompt:'轮到你发言'}
  for (let i=0;i<2;i++) await requestDecision(g,i,task)
  const prompts=bodies.map(b=>b.messages.at(-1).content)
  for (const [i,body] of bodies.entries()) {
    assert(!JSON.stringify(body).includes('秘密标记'))
    assert(!JSON.stringify(body).includes(buildMemo(g,1-i)))
    assert(prompts[i].includes(buildMemo(g,i)))
    assert(prompts[i].includes(buildDigest(g)))
    assert(prompts[i].indexOf('【局势板】')<prompts[i].indexOf('轮到你发言'))
  }
  g.enableFactCheck=false
  g.enableDigest=false
  const reply=await requestDecision(g,2,task)
  assert.equal(reply.message,'第9轮我投了2号')
  assert(!reply.factCheckFailed)
  assert.equal(bodies.length,3)
  assert.doesNotMatch(JSON.stringify(bodies[2]),/【局势板】|【你的公开记录】/)
  g.enableFactCheck=true
  await requestDecision(g,3,task)
  assert.doesNotMatch(JSON.stringify(bodies[3]),/【局势板】|【你的公开记录】/)
  g.enableDigest=true
  g.enableFactCheck=false
  await requestDecision(g,0,task)
  assert.match(bodies[4].messages.at(-1).content,/【局势板】/)
  assert(!JSON.stringify(bodies).includes('秘密标记'))
  clearGameSessions(g.id)
})

test('同一句事实错误只追问一次，二次仍错照常发言，诊断不公开且跳过回放',async t=>{
  const calls=[]
  const g=fixture(5,(game,i,task)=>i===0 && task.kind==='discussion'
    ? requestDecision(game,i,task) : {action:'pass'})
  mockChat(t,(_,opts)=>{
    calls.push(JSON.parse(opts.body))
    return result(JSON.stringify({action:'speak',message:calls.length===1?'3号在第1轮表示支持。':'第8轮我投了2号。'}))
  })
  await step(g)
  await step(g)
  assert.equal(calls.length,2)
  assert.match(calls[1].messages.at(-1).content,/3号并未在第1轮发言/)
  const warning=g.log.filter(e=>e.type==='fact_check')
  assert.equal(warning.length,1)
  assert.equal(warning[0].kind,'discussion')
  assert.equal(warning[0].player,g.players[0].name)
  assert.match(warning[0].detail,/第8轮/)
  assert(!g.history.join('').includes(warning[0].detail))
  assert(g.log.some(e=>e.type==='discussion' && e.message==='第8轮我投了2号。'))
  assert(!g.log.some(e=>['muted','model_pass'].includes(e.type)))
  assert(!buildFrames(g.log).some(e=>e.type==='fact_check'))
  clearGameSessions(g.id)
})


test('事实纠正成功后采纳新票，不添加失败标记，不额外请求',async t=>{
  let count=0
  const g=fixture(5)
  const player=g.players[1].name
  g.log.push({type:'dawn',round:1,deaths:[{name:player}]})
  mockChat(t,(_,opts)=>{
    const content=JSON.parse(opts.body).messages.at(-1).content
    if (++count===2) assert.match(content,/2号已在第1轮出局/)
    return result(JSON.stringify({action:'vote',target:count===1?3:4,message:count===1?'投3号，2号还活着':'投4号，他改了两次票'}))
  })
  const reply=await requestDecision(g,0,{kind:'vote',actions:['vote','pass'],targets:[2,3],prompt:'投票'})
  assert.equal(count,2)
  assert.equal(reply.target,4)
  assert(!reply.factCheckFailed)
  clearGameSessions(g.id)
})


test('警选投票引用 mayor_speech 无需纠错，最近发言保留竞选立场',async t=>{
  const g=fixture(5)
  t.after(()=>clearGameSessions(g.id))
  g.log.push({type:'mayor_speech',round:1,player:g.players[2].name,stance:'defense',message:'我支持先听完所有人。'})
  let calls=0
  mockChat(t,()=>{
    calls++
    return result(JSON.stringify({action:'vote',target:3,message:'投3号，3号在第1轮发言时说要听完所有人。'}))
  })
  const reply=await requestDecision(g,0,{kind:'mayor_vote',actions:['vote','pass'],targets:[2],prompt:'投票选警长。'})
  assert.equal(calls,1)
  assert(!reply.factCheckFailed)
  assert.match(buildMemo(g,2),/最近发言：第1轮，防守/)
})
