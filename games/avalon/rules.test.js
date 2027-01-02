import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runGame } from '../../core/game-runner.js'
import { setKeyLookup } from '../../core/llm-client.js'
import * as plugin from './index.js'
import { applyLady, ladyAvailable, applyTeamVote, resolveQuest, failsRequired, questSize } from './engine.js'
import { vision, party, lineup, questSizes } from './roles.js'
import { instructions, validateReply, prompt, outputLimit } from './prompts.js'
import { buildFrames, assignCast, awards, situation } from '../../client/src/utils/avalonRecording.js'

const matrix=[
  [5,3,2, [2,3,2,3,3]],
  [6,4,2, [2,3,4,3,4]],
  [7,4,3, [2,3,3,4,4]],
  [8,5,3, [3,4,4,5,5]],
  [9,6,3, [3,4,4,5,5]],
  [10,6,4,[3,4,4,5,5]],
]
for (const [n,good,evil,sizes] of matrix) {
  test(n+' 人：身份配额、扩展组合、任务人数和所需失败数',()=>{
    assert.deepEqual(questSizes(n),sizes)
    assert.deepEqual(sizes.map((_,q)=>questSize(n,q)),sizes)
    assert.deepEqual(sizes.map((_,q)=>failsRequired(n,q)), [1,1,1,n>=7?2:1,1])
    const expected=['merlin','percival',...Array(good-2).fill('loyal'),'assassin','morgana']
    for (const includeMordred of [false,true]) for (const includeOberon of [false,true]) {
      const opts={playerCount:n,includeMordred,includeOberon}
      const extras=[...(includeMordred?['mordred']:[]),...(includeOberon?['oberon']:[])]
      if ((includeOberon && n<7) || extras.length>evil-2) {
        assert.throws(()=>plugin.setup(opts),/仅|不足/)
      } else {
        assert.deepEqual(lineup(n,opts).sort(),[...expected,...extras,...Array(evil-2-extras.length).fill('minion')].sort())
      }
    }
  })
}

test('9 人默认值、逐座模型、品牌重名和密钥渠道前缀',()=>{
  const models=['openai/gpt-5','claude-opus','claude-sonnet','glm-4','qwen','kimi','gemini','deepseek','grok']
  const game=plugin.setup({playerModels:models})
  assert.deepEqual(game.players.map(p=>p.model),models)
  assert.deepEqual(game.players.slice(1,3).map(p=>p.name),['Claude · 2号','Claude · 3号'])
  assert.equal(game.historyRounds,5)
  assert.equal(plugin.defaultTokenBudget(9),4_000_000)
  assert.equal(outputLimit('kimi-k3'),6144)
  assert.equal(outputLimit('glm-5.1'),6144)
  assert.equal(outputLimit('glm-5.4'),6144)
  assert.equal(outputLimit('glm-4.7-flash'),2048)
  const cast=assignCast(game.players)
  assert.equal(new Set(cast.map(p=>p.label)).size,9)
})

for (const [key,invalid] of Object.entries({
  playerCount:[4,11,'9',5.3,NaN,null],
  playerModels:[null,[],Array(5).fill(' '),new Array(5),['a','b','c','d',3]],
  names:[[],['a','b','c','d',' a '],['a','b','c','d',''],Array(6).fill('x')],
  tokenBudget:[0,1.2,-1,null],intervalMs:[-1,1.1,60001],historyRounds:[0,16,2.2],
  discussionRounds:[2,-1,'1',false],includeMordred:[1],includeOberon:['yes'],enableThoughts:[0],model:[''],
})) {
  test('建局强校验 '+key,()=>{
    for (const x of invalid) assert.throws(()=>plugin.setup({playerCount:5,[key]:x}),/[\u4e00-\u9fff]/)
  })
}

test('角色视野逐席校验：梅林看不到莫德雷德，奥伯伦双向隔离，派西维尔不分真假',()=>{
  const game=plugin.setup({playerCount:10,includeMordred:true,includeOberon:true})
  const roles=['morgana','percival','assassin','merlin','mordred','oberon','loyal','loyal','loyal','loyal']
  const expected=[[3,5],[1,4],[1,5],[1,3,6],[1,3],[],[],[],[],[]]
  for (const [i,p] of game.players.entries()) Object.assign(p,{role:roles[i],party:party(roles[i])})
  for (const [i,ids] of expected.entries()) {
    assert.deepEqual(vision(game.players,i),ids)
    const clue=instructions(game,i).split('\n')[1]
    assert.deepEqual([...clue.matchAll(/(\d+)号/g)].map(m=>Number(m[1])),ids)
    assert(!game.history.includes(clue))
  }
  const standard=lineup(7).map(role=>({role,party:party(role)}))
  assert.deepEqual(vision(standard,6),[5,6])
})

function scripted(g,i,t) {
  const action=t.actions[0]
  const reply={action,message:'我看这车可以。'}
  if (action==='lady_inspect') reply.target=t.eligible[0]
  if (action==='propose') reply.targets=g.players.map(p=>p.index+1).slice(0,t.size)
  if (action==='assassinate') reply.target=g.players.find(p=>p.role==='loyal').index+1
  return reply
}
const simulate = (decide=scripted,options={})=>runGame(plugin,{playerCount:5,decide,...options})
const failCrew = (g,i,t)=>{
  if (t.kind==='propose') return {action:'propose',message:'发车',targets:g.players.slice().sort((a,b)=>a.party.localeCompare(b.party)).slice(0,t.size).map(p=>p.index+1)}
  return t.kind==='quest' && g.players[i].party==='evil' ? {action:'quest_fail'} : scripted(g,i,t)
}

for (const hit of [true,false]) test('三次成功，刺客'+(hit?'命中':'未命中'),async()=>{
  const events=[]
  const game=await simulate((g,i,t)=>{
    if (t.kind==='assassinate' && hit) return {action:'assassinate',target:g.players.findIndex(p=>p.role==='merlin')+1,message:'就选他。'}
    return scripted(g,i,t)
  },{onEvent:e=>events.push(e)})
  assert.equal(game.winner,hit?'evil':'good')
  assert.equal(game.winReason,hit?'assassination_hit':'assassination_miss')
  assert.equal(game.round,3)
  assert.equal(events.at(-2).type,'assassination')
  assert.deepEqual(events.filter(e=>e.type==='quest_result').map(e=>e.round),[1,2,3])
  assert.equal(events[0].players[0].role,undefined)
  assert(events.at(-1).players.every(p=>p.role && p.party && p.model))
})
test('三次任务失败立即结束且任务票永不归因',async()=>{
  const events=[]
  const game=await simulate(failCrew,{onEvent:e=>events.push(e)})
  assert.equal(game.winReason,'three_failed_quests')
  assert.equal(game.winner,'evil')
  assert(!events.some(e=>e.type==='assassination'))
  for (const q of game.questResults) assert(q.failCount>=1)
  for (const data of [events,game.log,game.history,game.questResults,buildFrames(events)]) {
    assert.doesNotMatch(JSON.stringify(data),/quest_fail|quest_success|ballots|"assassin":/)
  }
})
test('平票否决，五次同任务否决，队长逐次轮换',async()=>{
  const g=await simulate((g,i,t)=>t.kind==='team_vote'?{action:i<3?'approve':'reject',message:'意见'}:scripted(g,i,t),
    {playerCount:6,discussionRounds:0})
  assert.equal(g.winReason,'five_rejections')
  assert.equal(g.round,1)
  assert.equal(g.winner,'evil')
  assert(!g.log.some(e=>e.type==='speak'))
  const leaders=g.log.filter(e=>e.type==='propose').map(e=>g.players.findIndex(p=>p.name===e.leader))
  assert.equal(leaders.length,5)
  for (let i=1;i<5;i++) assert.equal(leaders[i],(leaders[i-1]+1)%6)
})

for (const [n,fails,success] of [[6,1,false],[7,1,true],[7,2,false]]) test(n+' 人第四任务 '+fails+' 张失败票',async()=>{
  const g=await simulate((g,i,t)=>{
    if (t.kind==='propose') return failCrew(g,i,t)
    if (t.kind==='quest' && (g.round===2 || (g.round===4 && g.team.indexOf(i)<fails))) return failCrew(g,i,t)
    return scripted(g,i,t)
  },{playerCount:n})
  assert.equal(g.questResults[3].failCount,fails)
  assert.equal(g.questResults[3].success,success)
})
test('善良失败票强制成功；投票必须每人一票',()=>{
  const g=plugin.setup({playerCount:5})
  g.team=g.players.filter(p=>p.party==='good').slice(0,2).map(p=>p.index)
  assert(resolveQuest(g,[false,false]).success)
  assert.throws(()=>applyTeamVote(g,[{voter:1,approve:true}]),/投票/)
})

test('组队表决冻结消息与历史，收齐前不亮票，讨论从下家开始',async()=>{
  const seen=[],order=[]
  const game=await simulate((g,i,t)=>{
    if (t.kind==='discuss' && g.round===1) order.push((i-g.leader+5)%5)
    if (t.kind==='team_vote' && g.round===1) {
      assert(!g.log.some(e=>e.type==='team_vote'))
      seen.push(prompt(g,i,t))
      return {action:'approve',message:'本轮表决暗记'+i}
    }
    return scripted(g,i,t)
  })
  assert.deepEqual(order,[1,2,3,4,0])
  assert.equal(seen.length,5)
  assert(!seen[1].includes('本轮表决暗记'))
  assert.equal(game.log.filter(e=>e.type==='team_vote'&&e.round===1).length,5)
})

test('严格 JSON 标号验证，纠错原因不采信发言座号，字数按码点',()=>{
  const proposal={actions:['propose'],size:2,count:5}
  for (const targets of [[1,1],[1,6],['1',2],[1,1.2],[0,1],[1],[1,2,3],undefined]) {
    assert.throws(()=>validateReply({action:'propose',targets,message:'我选1、2号'},proposal),e=>!!e.correction)
  }
  assert.throws(()=>validateReply('我投 2 号 {"action":"approve"}',{actions:['approve']}),/JSON/)
  assert.throws(()=>validateReply({action:'quest_fail'},{actions:['quest_success']}),/action/)
  for (const target of [0,1,6,'2',null]) assert.throws(()=>validateReply({action:'assassinate',target,message:'2号'},{actions:['assassinate'],count:5,seat:1}))
  for (const [action,limit] of Object.entries({propose:200,speak:250,approve:50,reject:50,assassinate:200})) {
    const reply=validateReply({action,targets:[1,2],target:2,message:'🌙'.repeat(300),thought:'想'.repeat(60)},{...proposal,seat:1,actions:[action]})
    assert.equal(Array.from(reply.message).length,limit)
    assert.equal(Array.from(reply.thought).length,50)
  }
  assert.throws(()=>validateReply({action:'speak',message:'我发誓'},{actions:['speak']}))
  assert.deepEqual(validateReply({action:'quest_fail',message:'1号秘密票',thought:'票型'},{actions:['quest_fail']}),{action:'quest_fail'})
})

test('模型失败时按规定代提、否决、成功、刺杀；代行事件有标记',async()=>{
  const g=await simulate(()=>null)
  assert.equal(g.winReason,'five_rejections')
  for (const e of g.log.filter(e=>e.type==='propose')) {
    const captain=g.players.findIndex(p=>p.name===e.leader)
    const expected=[captain,...g.players.map(p=>p.index).filter(i=>i!==captain).slice(0,1)].sort((a,b)=>a-b)
    assert.deepEqual(e.team,expected.map(i=>g.players[i].name))
    assert(e.fallback)
  }
  assert(g.log.some(e=>e.type==='model_pass'))
  const end=await simulate((g,i,t)=>{
    if (['quest','assassinate'].includes(t.kind)) return null
    if (t.kind==='discuss' && g.players[i].role==='assassin') {
      const last=g.players.findLast(p=>p.party==='good')
      return {action:'speak',message:'我怀疑'+(last.index+1)+'号。'}
    }
    return scripted(g,i,t)
  })
  assert(end.questResults.every(q=>q.success && !q.failCount))
  assert.equal(end.assassination,end.players.findLast(p=>p.party==='good').index)
  assert(buildFrames(end.log).some(e=>e.type==='quest_result' && e.fallback))
})
for (const includeLady of [false,true]) test('最坏 '+(includeLady?84:81)+' 阶段小于 90，第五次提队后正常终局',async()=>{
  let phases=0
  const counted={...plugin,getCurrentPhase(g){phases++;return plugin.getCurrentPhase(g)}}
  const game=await runGame(counted,{playerCount:9,includeLady,decide:(g,i,t)=>{
    if (t.kind==='team_vote' && g.rejections<4) return {action:'reject',message:'再换一车'}
    if ([2,4].includes(g.round)) return failCrew(g,i,t)
    return scripted(g,i,t)
  }})
  assert.equal(phases,includeLady?84:81)
  const uses=game.log.filter(e=>e.type==='lady_used')
  assert.deepEqual(uses.map(e=>e.round),includeLady?[2,3,4]:[])
  let holder=game.publicStart?.ladyHolder
  for (const use of uses) {
    const index=game.log.indexOf(use)
    assert.equal(game.log[index-1].type,'quest_result')
    assert.equal(game.log[index+1].type,'propose')
    assert.equal(game.log[index+1].round,use.round+1)
    assert.equal(use.holder,holder)
    assert.notEqual(use.target,holder)
    holder=use.target
  }
  assert.equal(new Set(uses.map(e=>e.target)).size,uses.length)
  assert.equal(game.ladyInspected.size,uses.length)
  assert.doesNotMatch(JSON.stringify([game.log,game.history,buildFrames(game.log),plugin.getDisplayState(game)]),/其阵营为|ladyResult|inspectionResult/)
  for (const seat of game.players) {
    const inspections=uses.filter(u=>u.holder===seat.index+1)
    assert.deepEqual(seat.inbox,inspections.map(u=>'你用湖中仙女查验了'+u.target+'号，其阵营为'+
      (game.players[u.target-1].party==='good'?'善良':'邪恶')+'。'))
    assert.doesNotMatch(instructions(game,seat.index),/其阵营为/)
    const view=prompt(game,seat.index,{kind:'speak',actions:['speak']})
    for (const use of uses) {
      assert.equal(view.includes('查验了'+use.target+'号，其阵营为'),seat.index+1===use.holder)
    }
  }
  assert(!ladyAvailable(game))
  assert.equal(game.round,5)
  assert.equal(game.questResults.length,5)
  assert.equal(game.winReason,'assassination_miss')
  assert.equal(game.log.filter(e=>e.type==='propose').length,25)
})
for (const [n] of matrix) test(n+' 人随机脚本全局终止',async()=>{
  const game=await simulate((g,i,t)=>{
    if (t.kind==='team_vote' && Math.random()<.48) return {action:'reject',message:'我不信'}
    if (t.kind==='quest' && Math.random()<.6) return failCrew(g,i,t)
    return scripted(g,i,t)
  },{playerCount:n})
  assert(['evil','good'].includes(game.winner))
  assert(game.round<=5)
  assert.notEqual(game.winReason,'max_rounds')
})
test('回放不提前展示身份、不保留诊断帧和个人任务票，规则代行可见',()=>{
  const players=plugin.setup().players
  const frames=buildFrames([
    {type:'game_start',players},{type:'provider_attempt_error',message:'诊断'},
    {type:'propose',player:'A',message:'提队',fallback:true},
    {type:'quest_fail',player:'A'},
    {type:'quest_result',player:'A',action:'quest_fail',team:['A','B'],failCount:1,success:false},
    {type:'game_end',players,winner:'evil'},
  ])
  assert.deepEqual(frames.map(f=>f.type),['game_start','propose','quest_result','game_end'])
  assert.doesNotMatch(JSON.stringify(frames.slice(0,-1)),/"role"|"party"|quest_fail|诊断/)
  assert(frames[1].fallback)
  assert(frames.at(-1).players.every(p=>p.role))
  assert.equal(situation(frames).quests.length,1)
  const medals=awards(frames,players,'good')
  assert(!medals.some(([key])=>key==='最佳演员'))
  assert(!JSON.stringify(medals).includes('0 分'))
})

test('任务前公开表决一次亮全，任务票不参与模型独白，角色独白默认关闭',async()=>{
  const events=[]
  const g=await simulate((g,i,t)=>({...scripted(g,i,t),thought:'我想听听大家怎么说。'}),{onEvent:e=>events.push(e)})
  const frames=buildFrames(events)
  assert.equal(frames.find(e=>e.type==='team_vote').votes.length,5)
  assert(!frames.some(e=>e.thought))
  assert(g.questResults.every(result=>!result.votes))
})

test('公开奖项：胜方队长、善胜不颁演员，多数人质疑后失去演员资格',()=>{
  const players=['A','B','C','D','E'].map((name,i)=>({name,party:i<3?'good':'evil'}))
  const recap=[
    {type:'quest_result',leader:'B',success:true},
    {type:'quest_result',leader:'B',success:true},
    {type:'speak',player:'C',message:'我怀疑4号'},
    {type:'speak',player:'B',message:'我怀疑4号'},
    {type:'speak',player:'A',message:'我怀疑4号'},
  ]
  const good=awards(recap,players,'good')
  assert.equal(good[0][1].name,'B')
  assert.equal(good[1][1].name,'B')
  assert.equal(good.length,2)
  assert.equal(awards(recap,players,'evil')[2][1].name,'E')
  assert.equal(awards([...recap,...recap.slice(2).map(e=>({...e,message:'我怀疑5号'}))],players,'evil').length,2)
})

test('同渠道相同版本的多席位使用序号，品牌与造型稳定；角色揭晓可倒退',()=>{
  const players=Array.from({length:5},(_,index)=>({name:'代号'+index,model:'lab/gpt-5'}))
  const cast=assignCast(players)
  assert.equal(cast[1].label,cast[0].label+'·2')
  assert.equal(new Set(cast.map(p=>p.label)).size,5)
  assert.deepEqual(cast[0].style,cast[1].style)
  const end=players.map((p,index)=>({...p,role:lineup(5)[index]}))
  const frames=buildFrames([{type:'game_start',players:end},{type:'game_end',players:end}])
  assert(frames[1].players[0].role)
  assert(!frames[0].players[0].role)
})

test('规则代行：无有效怀疑时选择最小善良座号，同分同理，不统计别人的发言',()=>{
  const game=plugin.setup({playerCount:7})
  const assassin=game.players.find(p=>p.role==='assassin')
  const seats=game.players.filter(p=>p.party==='good').map(p=>p.index+1)
  const suspicion=(player,target)=>({type:'speak',player,message:'我怀疑'+target+'号。'})
  game.log.push(suspicion('其他人',seats[2]))
  assert.equal(plugin.fallbackTarget(game,assassin.index),seats[0])
  game.log.push(suspicion(assassin.name,seats[2]),suspicion(assassin.name,seats[1]))
  assert.equal(plugin.fallbackTarget(game,assassin.index),seats[1])
  game.log.push({type:'speak',player:assassin.name,message:seats[2]+'号很像梅林'})
  assert.equal(plugin.fallbackTarget(game,assassin.index),seats[2])
})

// Exercise the production decision path: only the remote HTTP endpoint is fake.
// Each captured payload has already gone through decide(), prompt() and session trimming.
for (const discussionRounds of [0,1]) test('真实会话：讨论 '+discussionRounds+' 轮后，五名表决者看见提队和相同讨论，收齐前没有票型',async t=>{
  const models=Array.from({length:5},(_,i)=>'unit/voter-'+(i+1))
  const prompts=[], published=[]
  setKeyLookup(()=>({api_key:'dummy',base_url:'http://unit.invalid/v1'}),()=> 'unit')
  t.after(()=>setKeyLookup(null,null))
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'http://unit.invalid/v1/chat/completions')
    const {messages,model}=JSON.parse(opts.body)
    const last=messages.at(-1).content
    const line=last.split('\n').find(s=>s.includes('"action":'))
    const action=JSON.parse(line.slice(line.indexOf('{'))).action
    const reply={action,message:'我的看法还没变。'}
    if (action==='propose') {
      reply.targets=[5,2]
      reply.message='提名记号'+published.length/5
    }
    if (action==='speak') reply.message='讨论记号'+model
    if (action==='approve') {
      const proposal=Math.floor(prompts.length/5)
      prompts.push({model,last,messages,shown:published.length})
      reply.action=prompts.length%5===1?'approve':'reject'
      reply.message='密投暗记'+proposal+'_'+model
    }
    return Response.json({choices:[{message:{content:JSON.stringify(reply)}}],usage:{prompt_tokens:20,completion_tokens:10}})
  })
  const game=await runGame(plugin,{playerCount:5,discussionRounds,playerModels:models,
    onEvent:e=>{if(e.type==='team_vote') published.push(e)}})
  assert.equal(game.winReason,'five_rejections')
  assert(!game.log.some(e=>e.type==='model_pass'))
  const proposals=game.log.filter(e=>e.type==='propose')
  assert.equal(prompts.length,25)
  for (const [index,proposal] of proposals.entries()) {
    const batch=prompts.slice(index*5,index*5+5)
    assert.deepEqual(batch.map(p=>p.model),models)
    assert(proposal.message.includes('队长提队 [5、2]'))
    for (const {last,shown,messages} of batch) {
      assert.equal(shown,index*5)
      assert(last.includes(proposal.message),'缺少本次提队完整名单：'+proposal.message)
      assert(last.includes('提名记号'+index))
      if (index>0) assert(last.includes('密投暗记'+(index-1)+'_'))
      assert(last.includes('第1次任务'))
      assert(last.includes('已否决'+index+'次'))
      for (const voter of models) assert.equal(last.includes('讨论记号'+voter),!!discussionRounds)
      assert(!JSON.stringify(messages).includes('密投暗记'+index+'_'))
    }
  }
  assert.equal(published.length,25)
})

test('邪恶队友逐席标注座号和角色，梅林与派西维尔只有无标注的线索',()=>{
  const roles=['assassin','merlin','morgana','percival','mordred','oberon','loyal','loyal','loyal','loyal']
  const g=plugin.setup({playerCount:10,includeMordred:true,includeOberon:true})
  roles.forEach((role,i)=>Object.assign(g.players[i],{role,party:party(role)}))
  for (const [seat,expected] of [[1,'3号（莫甘娜）、5号（莫德雷德）'],[3,'1号（刺客）、5号（莫德雷德）'],[5,'1号（刺客）、3号（莫甘娜）']]) {
    const system=instructions(g,seat-1)
    assert(system.includes(expected),system.split('\n')[1])
    assert(!system.includes('不知道其具体角色'))
    assert(!system.includes('6号（奥伯伦）'))
  }
  const standard=plugin.setup({playerCount:7})
  const list=lineup(7)
  list.forEach((role,i)=>Object.assign(standard.players[i],{role,party:party(role)}))
  assert(instructions(standard,4).includes('7号（爪牙）'))
  assert(instructions(standard,6).includes('5号（刺客）、6号（莫甘娜）'))
  // Public rules still name the deck. The private seat list must never map those roles.
  const merlin=instructions(g,1), percival=instructions(g,3)
  assert(merlin.includes('1号、3号、6号'))
  assert(percival.includes('2号、3号'))
  assert.doesNotMatch(merlin.split('\n')[1].split('。')[0],/刺客|莫甘娜|爪牙|莫德雷德|奥伯伦/)
  for (const system of [merlin,percival,instructions(g,5)]) {
    assert.doesNotMatch(system,/\d+号[（(](?:梅林|莫甘娜|刺客|莫德雷德|奥伯伦|爪牙)/)
  }
  assert.doesNotMatch(instructions(g,5).split('\n')[1],/\d+号/)
})

test('扩展角色开关按人数、无爪牙、同时开启名额不足分别报错',()=>{
  for (const playerCount of [5,6]) {
    assert.throws(()=>plugin.setup({playerCount,includeMordred:true}),/莫德雷德.*无爪牙.*替换/)
    assert.throws(()=>plugin.setup({playerCount,includeOberon:true}),/奥伯伦.*7 人.*无爪牙.*替换/)
  }
  for (const playerCount of [7,8,9]) {
    assert.throws(()=>plugin.setup({playerCount,includeMordred:true,includeOberon:true}),/名额不足.*莫德雷德.*奥伯伦.*10 人/)
    for(const role of ['includeMordred','includeOberon']) assert.equal(plugin.setup({playerCount,[role]:true}).players.length,playerCount)
  }
  assert.equal(plugin.setup({playerCount:10,includeMordred:true,includeOberon:true}).players.length,10)
})

test('连续代行在第三次警告，按座隔离，不记录错误原文，不进模型上下文和回放',async()=>{
  let failed=0
  const events=[]
  const g=await simulate((g,i,t)=>{
    if (i===1 && failed<3) {
      failed++
      throw Object.assign(new Error('Authorization: Bearer private-secret'),{providerDetail:{message:'raw-body'}})
    }
    return scripted(g,i,t)
  },{playerModels:Array(5).fill('lab/sonnet-4-6?api_key=private-secret'),onEvent:e=>events.push({e,failed})})
  const warnings=events.filter(({e})=>e.type==='fallback_warning')
  assert.equal(warnings.length,1)
  const [{e,failed:at}]=warnings
  assert.equal(at,3)
  assert.equal(e.seat,2)
  assert.equal(e.model,'lab/sonnet-4-6')
  assert.equal(e.streak,3)
  // The runner adds usage totals to SSE. Check the raw event's allowlist separately.
  const raw=g.log.find(event=>event.type==='fallback_warning')
  assert.deepEqual(Object.keys(raw).sort(),['message','model','round','seat','streak','type'])
  assert.match(e.message,/2号.*sonnet-4-6.*3/)
  assert.doesNotMatch(JSON.stringify(e),/private-secret|raw-body|Authorization|Bearer/)
  assert(g.log.some(row=>row.type==='fallback_warning' && row.message===e.message))
  assert(!g.history.some(line=>line.includes(e.message)))
  assert(!buildFrames(events.map(({e})=>e)).some(f=>f.type==='fallback_warning'))
})

test('按座累计、正常回复清零，重新累计且每局每座最多警告三次',async()=>{
  const counts=[0,0,0,0,0]
  const events=[]
  const g=await simulate((g,i,t)=>{
    counts[i]++
    if(i===0 && counts[i]!==4) return null
    if(i===1 && counts[i]<=2) return null
    if(t.kind==='team_vote' && g.rejections<4) return {action:'reject',message:'换辆车'}
    return scripted(g,i,t)
  },{onEvent:e=>{if(e.type==='fallback_warning') events.push([e.seat,e.streak,counts[e.seat-1]])}})
  assert.equal(g.round,3)
  assert.deepEqual(events,[[1,3,3],[1,3,7],[1,6,10]])
  const normal=await simulate()
  assert(!normal.log.some(e=>e.type==='fallback_warning'))
})


test('阿瓦隆仍只请求 50 字短独白',()=>{
  const g=plugin.setup({playerCount:5,enableThoughts:true})
  const text=prompt(g,0,{kind:'speak',actions:['speak']})
  assert.match(text,/最多50字，只表达情绪/)
  assert.doesNotMatch(text,/analysis|心理分析/)
})


test('湖中仙女默认关闭，不接受非布尔开关；首任队长下家持牌，合法目标不含自己和已查座号',async()=>{
  const base=plugin.setup({playerCount:5})
  assert.doesNotMatch(instructions(base,0),/湖中仙女/)
  assert.doesNotMatch(prompt(base,0,{kind:'speak',actions:['speak']}),/湖中仙女/)
  assert.throws(()=>plugin.setup({includeLady:1}),/布尔/)
  const g=plugin.setup({playerCount:5,includeLady:true})
  assert.equal(g.ladyHolder,(g.leader+1)%5+1)
  assert.throws(()=>applyLady(g,g.ladyHolder,1))
  const actor=g.ladyHolder, target=actor%5+1
  g.round=2
  g.questResults=[{round:1,success:true},{round:2,success:false}]
  g.phase='lady'
  assert(ladyAvailable(g))
  for (const n of [actor,0,6,1.2,'1']) assert.throws(()=>applyLady(g,actor,n))
  assert.throws(()=>applyLady(g,target,actor))
  applyLady(g,actor,target)
  assert.equal(g.ladyHolder,target)
  assert(!ladyAvailable(g))
  assert.equal(g.players[actor-1].inbox.length,1)
  assert.equal(g.players[target-1].inbox.length,0)
  assert(!g.history.length && !g.log.length)
  const task={seat:actor,actions:['lady_inspect'],eligible:[target]}
  const parse=t=>validateReply({action:'lady_inspect',target:t,message:'🌙'.repeat(115)},task)
  for (const n of [actor,'2',0,1.2,8,null]) assert.throws(()=>parse(n),e=>!!e.correction)
  assert.equal(Array.from(parse(target).message).length,100)
  assert.deepEqual(validateReply({action:'lady_inspect',target},task),{action:'lady_inspect',target})
})

test('湖中仙女 3 次成功进入刺杀，3 次失败直接终局，均跳过第 3 次任务后的查验',async()=>{
  for (const choose of [scripted,failCrew]) {
    const game=await simulate(choose,{includeLady:true})
    assert.deepEqual(game.log.filter(e=>e.type==='lady_used').map(e=>e.round),[2])
    assert.equal(game.winReason,choose===scripted?'assassination_miss':'three_failed_quests')
  }
})

test('重复目标纠正一次，连续非法不得随机代选或跳过',async()=>{
  let retries=0
  const g=await simulate((g,i,t)=>{
    if (t.kind==='lady' && g.round===4 && retries++===0) return {action:'lady_inspect',target:[...g.ladyInspected][0]}
    if (t.kind==='lady' && g.round===4) assert.match(t.prompt,/错误/)
    return [2,4].includes(g.round)?failCrew(g,i,t):scripted(g,i,t)
  },{playerCount:9,includeLady:true})
  assert.equal(retries,2)
  assert.equal(g.ladyInspected.size,3)
  const bad=plugin.setup({playerCount:5,includeLady:true,decide:(_,i)=>({action:'lady_inspect',target:i+1})})
  bad.phase='lady'
  bad.round=2
  bad.questResults=[{round:1,success:true},{round:2,success:false}]
  await assert.rejects(plugin.getCurrentPhase(bad).execute(bad,{}),/有效查验目标/)
  assert.equal(bad.ladyInspected.size,0)
  assert.equal(bad.log.length,0)
})
