import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { getRecordingForm, getEloHistory, getEloRankings } from './elo.js'
import { app } from './index.js'
import { getDb, getGame, getGameLogs } from './db.js'
import { getGameControl } from '../core/game-runner.js'

test('录制：心跳、手动停止、补发事件、数据库会话、删除及渠道熔断',async t=>{
  const db = getDb(':memory:')
  assert.equal(db.name, ':memory:')
  db.prepare("INSERT INTO providers (id,name,api_key,enabled,base_url) VALUES (?,?,?,?,?)")
    .run('mockstudio','模拟渠道','mock-key',1,'https://mock.invalid/v1')
  const id='mockstudio/kimi-k3'
  db.prepare("INSERT INTO models (id,provider_id,model_id,display_name,enabled) VALUES (?,?,?,?,1)")
    .run(id,'mockstudio','kimi-k3','Kimi K3')
  const server = app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{
    server.closeAllConnections()
    server.close()
    db.close()
  })
  const real=globalThis.fetch
  const api=(path,method='GET',body,headers={})=>real(
    'http://127.0.0.1:'+server.address().port+'/api/games'+path,
    {method,body:JSON.stringify(body),headers:{'Content-Type':'application/json',...headers}}
  )
  // Titles must use the standings at this recording, never later results.
  const players = [{model:'A',party:'villager'},{model:'B',party:'werewolf'}]
  const row = db.prepare("INSERT INTO games(id,model,game_type,players,player_count,status,winner,created_at) VALUES (?, 'A','werewolf',?,2,'finished',?,?)")
  for (let n=1;n<=8;n++) row.run('film'+n,JSON.stringify(players),n===7?'werewolf':'villager','2025-03-0'+n)
  const start=await (await api('/film1/form')).json()
  assert.deepEqual(start.A,{rating:1500,delta:16,form:[]})
  assert.equal(start.B.delta,-16)
  const later=await (await api('/film7/form')).json()
  assert.deepEqual(later.A.form,[true,true,true,true,true])
  assert(later.A.delta<0 && later.B.delta>0)
  const following=await (await api('/film8/form')).json()
  assert.equal(following.A.rating,later.A.rating+later.A.delta)
  assert.deepEqual(following.A.form,[true,true,true,true,false])

  // Both matches open at 1500. The later starter settles first.
  const parallel=[{model:'X',party:'villager'},{model:'Y',party:'werewolf'}]
  const insert = db.prepare("INSERT INTO games (id,model,game_type,players,player_count,status,winner,created_at,finished_at) VALUES (?,'X','werewolf',?,2,?,?,?,?)")
  function addFilm(id,start,finish,winner) {
    insert.run(id,JSON.stringify(parallel),finish?'finished':'running',winner,start,finish)
  }
  const formFor = async id => (await (await api('/'+id+'/form')).json()).X
  const stamp = n=>'2026-03-01T00:0'+n+':00.000Z'
  addFilm('slow',stamp(1),stamp(5),'werewolf')
  addFilm('fast',stamp(2),stamp(3),'villager')
  addFilm('open',stamp(2),null,null)
  const frozen=await formFor('open')
  assert.deepEqual(frozen,{rating:1500,delta:0,form:[]})
  assert.deepEqual(await formFor('fast'),{rating:1500,delta:16,form:[]})
  const slow=await formFor('slow')
  assert.deepEqual(slow,{rating:1500,delta:-17,form:[]})
  addFilm('later',stamp(4),stamp(6),'villager')
  assert.deepEqual(await formFor('open'),frozen)
  assert.deepEqual(await formFor('slow'),slow)
  assert.deepEqual((await formFor('later')).form,[true])
  // Same result held only in memory, with a running checkpoint in SQLite.
  const shadow=getRecordingForm('open',parallel,{created_at:stamp(2),finished_at:stamp(5),status:'finished',winner:'werewolf'})
  assert.equal(shadow.X.rating,1500)
  assert(shadow.X.delta<0 && shadow.Y.delta>0)
  assert.deepEqual(await formFor('open'),frozen)

  await t.test('历史按完赛顺序使用真实阵营均分，与每局排行榜一致',()=>{
    const matches = [
      ['H','J','villager',1500],
      ['H','K','werewolf',1500],
      ['H','J','werewolf',1484],
      ['H','L','villager',1500],
    ]
    const ratings=[1500]
    for (const [i,[good,evil,winner]] of matches.entries()) {
      const seats=[{model:good,party:'villager'},{model:evil,party:'werewolf'}]
      insert.run('history'+i,JSON.stringify(seats),'finished',winner,stamp(5-i),stamp(6+i))
      ratings.push(getEloRankings().overall.find(p=>p.model==='H').rating)
    }
    const history=getEloHistory('H')
    assert.deepEqual(history.map(r=>r.opponentAvg),matches.map(m=>m[3]))
    assert.deepEqual(history.map(r=>r.rating_before),ratings.slice(0,-1))
    assert.deepEqual(history.map(r=>r.rating_after),ratings.slice(1))
    assert.equal(Math.round(getEloHistory('J')[1].opponentAvg),ratings[2])
  })

  let pending, calls=0, broken=false
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'https://mock.invalid/v1/chat/completions')
    calls++
    if (broken) return Response.json({
      error:{code:'invalid_auth',message:'密钥无效 mock-key Authorization: Bearer sk-invalid'},
      request_id:'request-test', extra:'never store the body',
    },{status:401})
    if(calls===1) return Response.json({
      choices:[{message:{content:'我决定空刀。{"action":"pass","target":5}'}}],
      usage:{prompt_tokens:14, completion_tokens:15},
    })
    pending=opts.signal
    return new Promise(()=>{})
  })
  const config = {gameType:'werewolf', playerCount:5, playerModels:Array(5).fill(id)}
  async function create(){
    const r=await api('/run','POST',config)
    assert.equal(r.status,200)
    const {gameId}=await r.json()
    return gameId
  }

  // Fire just the heartbeat on demand while leaving real request timers in place.
  const startInterval=globalThis.setInterval
  let pulse, timer
  const cleared = new Set()
  const clear = globalThis.clearInterval
  t.mock.method(globalThis,'clearInterval',handle=>{cleared.add(handle);clear(handle)})
  t.mock.method(globalThis,'setInterval',(fn,ms,...args)=>{
    const handle=startInterval(fn,ms,...args)
    if(ms===15000) { pulse=fn;timer=handle }
    return handle
  })
  const recording=await create()
  assert(pending && !pending.aborted)
  const route='/'+recording
  const stream=await api(route+'/stream')
  const reader=stream.body.getReader()
  let data=''
  async function readUntil(match){
    while (!data.includes(match)){
      const chunk=await reader.read()
      if (chunk.done) break
      data+=new TextDecoder().decode(chunk.value)
    }
    assert(data.includes(match))
  }
  await readUntil('game_start')
  const bulkDelete=ids=>api('/bulk-delete','POST',{ids})
  assert.equal((await bulkDelete([])).status,400)
  assert.equal((await bulkDelete([recording])).status,400)
  assert(getGameControl(recording))
  const initialSignal = pending
  assert.equal((await api(route+'/pause','POST')).status,200)
  await readUntil('game_paused')
  assert(initialSignal.aborted)
  assert.equal((await api(route+'/resume','POST')).status,200)
  await readUntil('game_resumed')
  assert.notEqual(initialSignal,pending)
  pulse()
  await readUntil(': heartbeat')
  assert.equal((await api(route+'/stop','POST')).status,200)
  await readUntil('event: done')
  assert(pending.aborted)
  assert(!getGameControl(recording))
  assert.equal(getGame(recording).win_reason,'stopped_by_user')
  assert(cleared.has(timer))
  const replay=await (await api(route+'/stream')).text()
  assert(replay.includes('game_start') && replay.includes('stopped_by_user'))
  const resumed=await (await api(route+'/stream','GET',undefined,{'Last-Event-ID':'1'})).text()
  assert(!resumed.includes('game_start') && resumed.includes('event: done'))
  const sessions=await (await api(route+'/sessions')).json()
  assert.equal(sessions.players.length,5)
  assert(Object.keys(sessions.sessions).length>0)
  assert(getGameLogs(recording).every(e=>e.type!=='heartbeat'))
  assert.equal((await api(route,'DELETE')).status,200)
  assert.equal((await api(route+'/stream')).status,404)

  // Simulate a disk failure after the game row was written but before
  // the final log entry. The transaction must roll back and keep the replay.
  calls=0
  const unsaved=await create()
  const path='/'+unsaved
  db.exec("CREATE TEMP TRIGGER block_final BEFORE INSERT ON game_logs WHEN NEW.type='game_end' BEGIN SELECT RAISE(ABORT, 'disk full'); END")
  assert.equal((await api(path+'/stop','POST')).status,200)
  const memoryReplay=await (await api(path+'/stream')).text()
  assert(memoryReplay.includes('saveError') && memoryReplay.includes('stopped_by_user'))
  assert.equal(getGame(unsaved).status,'running')
  const info=await (await api(path)).json()
  assert(info.saveError.includes('内存'))
  assert.equal(info.win_reason,'stopped_by_user')
  const logs=await (await api(path+'/logs')).json()
  assert.equal(logs.at(-1).type,'game_end')
  assert.equal(logs.at(-1)._seq,logs.length-1)
  const inspector=await (await api(path+'/sessions')).json()
  assert(Object.keys(inspector.sessions).length>0)
  assert.equal((await bulkDelete([unsaved])).status,409)
  assert.equal((await api(path,'DELETE')).status,409)
  assert.equal((await api(path+'/retry-save','POST')).status,503)
  assert.equal((await api('?status=unfinished','DELETE')).status,409)
  db.exec('DROP TRIGGER block_final')
  assert.equal((await api(path+'/retry-save','POST')).status,200)
  assert.equal(getGame(unsaved).win_reason,'stopped_by_user')
  assert.deepEqual(getGameLogs(unsaved),logs)
  assert.equal((await api(path+'/retry-save','POST')).status,409)
  assert(!(await (await api(path+'/stream')).text()).includes('saveError'))

  broken=true
  const before=calls
  const failure=await create()
  assert.equal(calls-before,2)
  assert.equal(getGame(failure).win_reason,'provider_error')
  const detail=getGameLogs(failure).find(e=>e.type==='provider_error')
  assert.equal(detail.status,401)
  assert(detail.message.includes('mockstudio') && detail.message.includes('kimi-k3'))
  assert(!detail.message.includes('secret body'))
  const attempts=getGameLogs(failure).filter(e=>e.type==='provider_attempt_error')
  assert.deepEqual(attempts.map(e=>e.attempt),[1,2])
  assert.equal(detail.providerCode,'invalid_auth')
  assert.equal(detail.requestId,'request-test')
  assert(detail.providerMessage.includes('密钥无效'))
  assert(!/mock-key|sk-invalid|never store the body/.test(JSON.stringify(getGameLogs(failure))))

  const ids=[unsaved,failure]
  assert.equal((await bulkDelete([unsaved,'unknown-id'])).status,404)
  assert(getGame(unsaved))
  assert.equal((await api(path+'/save','PUT')).status,200)
  assert.equal((await bulkDelete(ids)).status,409)
  assert.equal((await api(path+'/save','PUT')).status,200)
  db.exec("CREATE TEMP TRIGGER block_delete BEFORE DELETE ON games WHEN OLD.status='error' BEGIN SELECT RAISE(ABORT, 'locked'); END")
  assert.equal((await bulkDelete(ids)).status,500)
  assert.deepEqual(getGameLogs(unsaved),logs)
  assert(getGame(failure))
  db.exec('DROP TRIGGER block_delete')
  const removed=await bulkDelete(ids)
  assert.equal(removed.status,200)
  assert.equal((await removed.json()).deleted,2)
  for (const id of ids) {
    assert.equal(getGame(id),null)
    assert.deepEqual(getGameLogs(id),[])
    assert.equal((await api('/'+id+'/stream')).status,404)
    assert.deepEqual((await (await api('/'+id+'/sessions')).json()).sessions,{})
  }
})
