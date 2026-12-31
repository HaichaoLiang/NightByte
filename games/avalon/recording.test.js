import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { app } from '../../server/index.js'
import { getDb, getGame, getGameLogs } from '../../server/db.js'
import { buildFrames, situation } from '../../client/src/utils/avalonRecording.js'
import { getEloRankings, getRecordingForm } from '../../server/elo.js'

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
  let invalidLady=true, resumeSecond, holdSecond=false, echoed=false
  const secondGate=new Promise(resolve=>{resumeSecond=resolve})
  t.after(()=>resumeSecond())
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'http://unit.invalid/v1/chat/completions')
    const {messages,model}=JSON.parse(opts.body)
    const last=messages.at(-1).content
    requests.push({model,messages})
    if (requests.length===1) await gate
    if (holdSecond) { holdSecond=false; await secondGate }
    if (!echoed && last.includes('其阵营为')) {
      echoed=true
      return Response.json({error:{message:last,code:'unit_echo'}},{status:400})
    }
    const line=last.split('\n').find(s=>s.includes('"action":'))
    const shape=JSON.parse(line.slice(line.indexOf('{')))
    const action=shape.action.split('/')[0]
    const reply={action,message:'我看这队值得试一次。'}
    if (action==='lady_inspect') {
      reply.target=invalidLady ? Number(last.match(/当前湖中仙女持有者：(\d+)/)[1]) : shape.target
      invalidLady=false
      reply.thought='保密查验标记'
      reply.party='保密阵营标记'
    }
    if (action==='propose') reply.targets=shape.targets
    if (action==='assassinate') reply.target=shape.target
    if (action==='quest_success') reply.message='密封票内容禁止留档'
    const content=requests.length===1?'发车 2 号，3 号':JSON.stringify(reply)
    return Response.json({choices:[{message:{content}}],usage:{prompt_tokens:100,completion_tokens:20}})
  })
  const config={gameType:'avalon',playerCount:5,playerModels:models,discussionRounds:1}
  for (const extra of [{includeLady:'false'},{playerCount:4},{playerModels:[]},{includeOberon:true},{discussionRounds:2},{names:Array(5).fill('a')},{tokenBudget:0}]) {
    assert.equal((await api('/run',{...config,...extra})).status,400)
  }
  assert.equal(requests.length,0)
  for(const invalid of [{...config,playerModels:null,modelA:'a',modelB:'b'},{...config,playerCount:11},{...config,discussionRounds:-1}]) {
    assert.equal((await api('/battle',{...invalid,count:2})).status,400)
  }
  // Same model names in a prior werewolf game must not change Avalon Elo.
  db.prepare("INSERT INTO games(id,model,game_type,players,player_count,status,winner,created_at) VALUES ('other-film',?,'werewolf',?,2,'finished','villager','2020-01-01')")
    .run(models[0],JSON.stringify([{model:models[0],party:'villager'},{model:models[1],party:'werewolf'}]))
  const res=await api('/run',config)
  assert.equal(res.status,200)
  const {gameId}=await res.json()
  const route='/'+gameId
  const live=await api(route+'/stream')
  assert.equal(live.status,200)
  assert.match(live.headers.get('content-type'),/event-stream/)
  assert(getGame(gameId).players.every(p=>!p.role && !p.party))
  assert.deepEqual((await (await api(route+'/sessions')).json()).sessions,{})
  const firstForm=await (await api(route+'/form')).json()
  for(const model of models) assert.deepEqual(firstForm[model],{rating:1500,form:[],delta:0})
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

  // The second game sees only the first game's settled Avalon rating.
  const offset=requests.length
  holdSecond=true
  const second=await (await api('/run',{...config,includeLady:true})).json()
  const next='/'+second.gameId
  const channel=await api(next+'/stream')
  const liveForm=await (await api(next+'/form')).json()
  resumeSecond()
  const stream2=await channel.text()
  const archive=getGameLogs(second.gameId)
  const nextGame=getGame(second.gameId)
  const frames=buildFrames(archive)
  const start=archive[0], use=archive.find(e=>e.type==='lady_used')
  assert(echoed)
  assert(archive.some(e=>e.type==='provider_attempt_error' && e.status===400 && !e.providerMessage))
  assert.doesNotMatch(stream2,/其阵营为|保密查验标记|保密阵营标记/)
  assert.equal(nextGame.status,'finished')
  const firstLeader=archive.find(e=>e.type==='propose').leader
  assert.equal(start.ladyHolder,(start.players.findIndex(p=>p.name===firstLeader)+1)%5+1)
  assert.equal(use.holder,start.ladyHolder)
  assert.notEqual(use.target,use.holder)
  assert.equal(situation(frames.slice(0,frames.findIndex(e=>e.type==='lady_used'))).ladyHolder,use.holder)
  assert.equal(situation(frames).ladyHolder,use.target)
  assert.equal(archive.filter(e=>e.type==='lady_used').length,1)
  assert.deepEqual(Object.keys(use).filter(k=>!/^(_seq|tokens|apiCalls)/.test(k)).sort(),['holder','message','player','round','target','type'])
  const calls=requests.slice(offset)
  const inspections=calls.filter(r=>r.messages.at(-1).content.includes('action 只能填 lady_inspect'))
  assert.equal(inspections.length,2)
  assert.match(inspections[1].messages.at(-1).content,/错误.*可选/)
  const marker='你用湖中仙女查验了'+use.target+'号，其阵营为'+(nextGame.players[use.target-1].party==='good'?'善良':'邪恶')
  for (const [index,model] of models.entries()) {
    const payloads=calls.filter(r=>r.model===model.split('/')[1])
    assert(payloads.length)
    assert(payloads.every(r=>r.messages[0].content.includes('湖中仙女')))
    assert.equal(JSON.stringify(payloads).includes(marker),index+1===use.holder)
  }
  assert.doesNotMatch(JSON.stringify([nextGame,archive,stream2,frames,await (await api(next+'/sessions')).json()]),/其阵营为|保密查验标记|保密阵营标记/)
  const before=await (await api(next+'/form')).json()
  const after=await (await api(route+'/form')).json()
  // No in-memory opening: recompute from the stored order just like a cold replay.
  assert.deepEqual({...getRecordingForm(nextGame.id,nextGame.players)},before)
  assert.deepEqual({...getRecordingForm(game.id,game.players)},after)
  for (const p of game.players) {
    const row=rankings.find(r=>r.model===p.model)
    assert.deepEqual(liveForm[p.model],{rating:row.rating,form:[p.party===game.winner],delta:0})
    assert.equal(before[p.model].rating,row.rating)
    assert.deepEqual(before[p.model].form,[p.party===game.winner])
    assert.equal(after[p.model].rating,1500)
    assert.equal(after[p.model].delta,row.rating-1500)
  }
  const settled=getEloRankings().byGame.avalon.overall
  for (const row of settled) {
    assert.equal(before[row.model].rating+before[row.model].delta,row.rating)
  }
  // A tiny budget must stop the runner, even inside a decision.
  const paused=await api('/run',{...config,tokenBudget:80})
  assert.equal(paused.status,200)
  const other=(await paused.json()).gameId
  const ended=await (await api('/'+other+'/stream')).text()
  assert(ended.includes('budget_exceeded'))
  assert.equal(getGame(other).winner,'draw')
  assert.equal(getGame(other).win_reason,'token_budget')
  assert.deepEqual(getEloRankings().byGame.avalon.overall,settled)
})
