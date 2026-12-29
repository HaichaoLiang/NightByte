import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { app } from '../../server/index.js'
import { getDb, getGame, getGameLogs } from '../../server/db.js'
import { getEloRankings } from '../../server/elo.js'

test('五人 HTTP 建局 → 真实 SSE → SQLite 回放和 Elo：模拟模型纠错与秘密任务隔离', {timeout:15000},async t=>{
  const db=getDb(':memory:')
  assert.equal(db.name,':memory:')
  db.prepare("INSERT INTO providers (id,name,api_key,enabled,base_url) VALUES (?,?,?,?,?)")
    .run('test-avalon','场内测试','dummy',1,'http://unit.invalid/v1')
  const models=Array.from({length:5},(_,i)=>'test-avalon/unit-'+i)
  const insert=db.prepare("INSERT INTO models (id,provider_id,model_id,display_name,enabled) VALUES (?,?,?,?,1)")
  models.forEach((model,i)=>insert.run(model,'test-avalon','unit-'+i,'模拟选手'+(i+1)))
  const server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close();db.close()})
  const real=globalThis.fetch
  const api=(path,body)=>real('http://127.0.0.1:'+server.address().port+'/api/games'+path,
    body ? {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {})
  let release
  const gate=new Promise(resolve=>{release=resolve})
  t.after(()=>release())
  const requests=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'http://unit.invalid/v1/chat/completions')
    const {messages,model}=JSON.parse(opts.body)
    const last=messages.at(-1).content
    requests.push({model,messages})
    if (requests.length===1) await gate
    const line=last.split('\n').find(s=>s.includes('"action":'))
    const shape=JSON.parse(line.slice(line.indexOf('{')))
    const action=shape.action.split('/')[0]
    const reply={action,message:'我看这队值得试一次。'}
    if (action==='propose') reply.targets=shape.targets
    if (action==='assassinate') reply.target=shape.target
    if (action==='quest_success') reply.message='密封票内容禁止留档'
    const content=requests.length===1?'发车 2 号，3 号':JSON.stringify(reply)
    return Response.json({choices:[{message:{content}}],usage:{prompt_tokens:100,completion_tokens:20}})
  })
  const config={gameType:'avalon',playerCount:5,playerModels:models,discussionRounds:1}
  for (const extra of [{playerCount:4},{playerModels:[]},{includeOberon:true},{discussionRounds:2},{names:Array(5).fill('a')},{tokenBudget:0}]) {
    assert.equal((await api('/run',{...config,...extra})).status,400)
  }
  assert.equal(requests.length,0)
  for(const invalid of [{...config,playerModels:null,modelA:'a',modelB:'b'},{...config,playerCount:11},{...config,discussionRounds:-1}]) {
    assert.equal((await api('/battle',{...invalid,count:2})).status,400)
  }
  const res=await api('/run',config)
  assert.equal(res.status,200)
  const {gameId}=await res.json()
  const route='/'+gameId
  const live=await api(route+'/stream')
  assert.equal(live.status,200)
  assert.match(live.headers.get('content-type'),/event-stream/)
  assert(getGame(gameId).players.every(p=>!p.role && !p.party))
  assert.deepEqual((await (await api(route+'/sessions')).json()).sessions,{})
  release()
  const raw=await live.text()
  assert(raw.includes('event: done'))
  const events=raw.split('\n\n').filter(x=>x.includes('event: game\n')).map(x=>JSON.parse(x.split('data: ')[1]))
  assert.equal(events[0].type,'game_start')
  assert.equal(events.at(-1).type,'game_end')
  assert.equal(events.filter(e=>e.type==='quest_result').length,3)
  assert.equal(events.filter(e=>e.type==='team_vote').length,15)
  assert.equal(events.filter(e=>e.type==='speak').length,15)
  assert(!events.some(e=>e.type==='model_pass'))
  assert.equal(requests.length,42)
  assert.match(requests[1].messages.at(-1).content,/JSON.*纠正|错误/)
  const game=getGame(gameId)
  const logs=getGameLogs(gameId)
  assert.equal(Object.keys(game.session_stats).length,5)
  assert(Object.values(game.session_stats).every(stats=>Object.keys(stats).join()==='tokens'))
  assert.equal(Object.values(game.session_stats).reduce((n,row)=>n+row.tokens.calls,0),requests.length)
  assert.equal(game.status,'finished')
  assert.deepEqual(logs.map(({_seq,...event})=>event),events)
  assert.doesNotMatch(JSON.stringify(events.slice(0,-1)),/"role"|"party"|quest_fail|quest_success|密封票内容/)
  assert.doesNotMatch(JSON.stringify([game,logs]),/密封票内容|quest_success|quest_fail/)
  assert(events.at(-1).players.every(p=>p.role && p.party))
  assert(!logs.some(e=>e.kind==='quest' && (e.player || e.model)))
  const firstBallot=events.find(e=>e.type==='team_vote')
  assert.equal(firstBallot.votes.length,5)
  assert(firstBallot.votes.every(v=>typeof v.approve==='boolean'))
  assert.deepEqual(events.at(-1).players.map(p=>p.model),models)
  // Secret responses must never reach a later model, even on the same seat.
  for (const r of requests) assert(!JSON.stringify(r.messages).includes('密封票内容'))
  const rankings=getEloRankings().byGame.avalon.overall
  assert.equal(rankings.length,5)
  for (const p of game.players) {
    const row=rankings.find(r=>r.model===p.model)
    assert.equal(row.wins,Number(game.winner===p.party))
    assert.equal(row.rating,p.party===game.winner?1516:1484)
  }
  const replay=await (await api(route+'/logs')).json()
  assert.deepEqual(replay,logs)
  const stream=await (await api(route+'/stream')).text()
  assert(stream.includes('event: done'))
  assert(!stream.includes('密封票内容'))
  const totals=events.at(-1)
  assert.equal(totals.round,3)
  assert.equal(totals.tokensUsed,requests.length*120)
  t.diagnostic('5 人模拟：'+events.length+' 帧，'+requests.length+' 次模型请求，输入 '+requests.length*100+'，输出 '+requests.length*20+'，Token 合计 '+totals.tokensUsed)

  // A tiny budget must stop the runner, even inside a decision.
  const paused=await api('/run',{...config,tokenBudget:80})
  assert.equal(paused.status,200)
  const other=(await paused.json()).gameId
  const ended=await (await api('/'+other+'/stream')).text()
  assert(ended.includes('budget_exceeded'))
  assert.equal(getGame(other).winner,'draw')
  assert.equal(getGame(other).win_reason,'token_budget')
  assert.deepEqual(getEloRankings().byGame.avalon.overall,rankings)
})
