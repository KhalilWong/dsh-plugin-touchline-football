import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const result = await build({
  stdin: { contents: readFileSync('plugin/src/skin.tsx', 'utf8') + '\nexport { LiveFeed, view, playback, createReplayMatch, keyMoments, liveQuality, positionWait }; export { analysisFor } from "./moments";',
    resolveDir: fileURLToPath(new URL('../plugin/src/', import.meta.url)), loader: 'tsx' },
  bundle: true, write: false, format: 'cjs', platform: 'node',
  loader: { '.css': 'text' }, external: ['react', 'react/jsx-runtime'],
});
const fixture = {
  id: 'demo', title: 'Demo', source: 'synthetic', fps: 1, duration: 1, hasBall: true,
  teams: [{ id: 'h', name: 'Home', abbr: 'H', color: '#ff0000' },
    { id: 'a', name: 'Away', abbr: 'A', color: '#0000ff' }],
  players: Array.from({ length: 22 }, (_, i) => ({ id: String(i), name: String(i), jersey: String(i + 1), teamId: i < 11 ? 'h' : 'a' })),
  frames: Array(46).fill(50),
};
function setup(clock = Date) {
  const requests = [], timers = new Map(), delays = new Map(); let serial = 0;
  const context = vm.createContext({
    module: { exports: {} }, require: createRequire(import.meta.url), console, AbortController, AbortSignal, Date:clock,
    window: { localStorage: { getItem: () => null },
      setTimeout: (fn,ms) => { timers.set(++serial, fn); delays.set(serial,ms); return serial; },
      clearTimeout: (id) => timers.delete(id) },
    fetch: (url, options) => new Promise(resolve => requests.push({ url, signal: options.signal, reply: data => resolve({ ok: true, json: async () => data }) })),
  });
  vm.runInContext(result.outputFiles[0].text, context);
  const api = context.module.exports;
  return { ...api, feed: new api.LiveFeed(), requests, timers, delays };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('only subscribed changes from the displayed match can notify, with delay and cleanup',()=>{
  const s=setup(), live={...splitFixture(s),splitPlays:false};
  const goal={...live,home:{...live.home,score:1}};
  s.feed.publish(live);
  s.feed.publish(goal);
  assert.equal(s.view.notice,undefined);
  s.view.prefs.alerts=['开赛','进球','红牌','终场'];
  s.view.delay=15;
  const show=m=>{s.feed.publish(m);assert.equal(s.delays.get([...s.timers.keys()].at(-1)),15000);fire(s,[...s.timers.keys()].at(-1));};
  show({...live,status:{...live.status,state:'pre'}});
  show(live);assert.match(s.view.notice,/开赛/);
  s.feed.publish(goal);
  assert.doesNotMatch(s.view.notice,/进球/);
  fire(s,[...s.timers.keys()].at(-1));
  assert.match(s.view.notice,/进球/);
  const red={...goal,plays:[{...action,type:'red-card',red:true,teamId:'h'}]};
  show(red);assert.match(s.view.notice,/红牌/);
  fire(s,s.feed.noticeTimer);
  show(red);assert.equal(s.view.notice,undefined);
  show({...red,status:{...red.status,state:'post'}});
  assert.match(s.view.notice,/终场/);
  s.feed.dispose();assert.equal(s.view.notice,undefined);assert.equal(s.timers.size,0);
});

test('pre-match uses slow score polling without play requests, starts plays at kickoff',async()=>{
  const s=setup(), live=splitFixture(s);
  s.feed.select(live.id);
  s.requests[0].reply({...live,status:{...live.status,state:'pre'}});
  await flush();
  assert.equal(s.requests.length,1);
  assert.ok(s.delays.get(s.feed.matchTimer)>14000);
  fire(s,s.feed.matchTimer);
  s.requests[1].reply(live);await flush();
  assert.match(s.requests.at(-1).url,/part=plays/);
  s.feed.dispose();
});

test('a slow local import cannot replace a newer selection, damaged files never send a request',async()=>{
  const s=setup();
  let resolve;
  const pending=s.feed.playReplay(':local',{size:20,text:()=>new Promise(done=>{resolve=done;})});
  await s.feed.playReplay(':demo');
  const old=s.playback.file;
  resolve(JSON.stringify(fixture));await pending;
  assert.equal(s.playback.file,old);
  for(const data of ['{',JSON.stringify({...fixture,frames:Array(46).fill('bad')}),JSON.stringify({...fixture,periods:[1,2]})]){
    await s.feed.playReplay(':local',{size:data.length,text:async()=>data});
    assert.equal(s.playback.file,old);
    assert.match(s.view.replayError,/重新转换/);
  }
  assert.equal(s.requests.length,0);
  s.feed.dispose();
});

function splitFixture(s) {
  const m = s.createReplayMatch({...fixture,id:'123456'});
  return {...m, splitPlays:true, fetchedAt:'2026-12-01T12:00:00Z'};
}
const batch = (plays,extra={}) => ({id:'123456',offset:0,count:plays.length,plays,
  revision:'v1',fetchedAt:'2026-12-01T12:00:01Z',...extra});
const action = {id:'a',order:0,totalClock:10,period:1,type:'pass',x:20,y:30,x2:null,y2:null};

test('position wait follows the displayed event across duplicate calibrations and clears on a correction',()=>{
  let now=Date.parse('2026-12-01T12:00:00Z');
  const s=setup(class extends Date {static now(){return now;}});
  const m=splitFixture(s);
  const show=(point,extra={})=>s.feed.publish({...m,plays:[point],fetchedAt:new Date(now).toISOString(),...extra});
  const old={...action,wallclock:'2026-12-01T11:57:00Z'};
  show(old);
  assert.match(s.liveQuality(s.view),/来源 180 秒前/);
  now+=29999;
  assert.equal(s.positionWait(s.view),'');
  now++;
  show({...old},{home:{...m.home,score:1}});
  assert.equal(s.positionWait(s.view),'位置已 30 秒未更新');
  assert.equal(s.view.snapshot.score.home,1);
  now+=120000;
  show({...old,wallclock:new Date(now).toISOString()});
  assert.equal(s.positionWait(s.view),'位置已 150 秒未更新');
  assert.match(s.liveQuality(s.view),/比分 0 秒前/);
  for(const override of [{review:{}},{mode:'replay'},{hasCoordinates:false},{error:'事件暂不可用'}]){
    assert.equal(s.positionWait({...s.view,...override}),'');
  }
  show({...action,x:78});
  assert.equal(s.positionWait(s.view),'');
  now+=31000;
  show({...action,x:78,id:'b'});
  assert.equal(s.positionWait(s.view),'');
  s.feed.dispose();
});

test('intentional delay, breaks and match selection do not inherit a position wait',()=>{
  let now=1000;
  const s=setup(class extends Date {static now(){return now;}});
  const m={...splitFixture(s),plays:[action]};
  s.view.delay=60;
  s.feed.publish(m);
  now+=60000;
  fire(s,[...s.timers.keys()].at(-1));
  assert.equal(s.positionWait(s.view),'');
  s.view.delay=0;
  now+=40000;
  for(const name of ['STATUS_HALFTIME','STATUS_SUSPENDED']){
    s.feed.publish({...m,status:{...m.status,name}});
    assert.equal(s.positionWait(s.view),'');
    assert.match(s.liveQuality(s.view),/中场休息|比赛暂停/);
  }
  now+=900000;
  s.feed.publish(m);
  assert.equal(s.positionWait(s.view),'');
  now+=40000;
  s.feed.publish({...m,status:{...m.status,period:2}});
  assert.equal(s.positionWait(s.view),'');
  assert.match(s.liveQuality(s.view),/等待下半场/);
  s.feed.publish(m);
  now+=40000;
  s.feed.select('654321');
  assert.equal(s.positionWait(s.view),'');
  s.feed.dispose();
});
function fire(s,key) {
  const fn=s.timers.get(key);
  s.timers.delete(key);
  fn();
}

test('late play response merges into corrected score, old match cannot bleed into next selection', async () => {
  const s=setup(), m=splitFixture(s);
  s.feed.select(m.id);
  s.requests[0].reply(m); await flush();
  assert.match(s.requests[1].url,/part=plays/);
  assert.equal(s.view.snapshot.score.home,0);
  fire(s,s.feed.matchTimer);
  s.requests[2].reply({...m,home:{...m.home,score:2},fetchedAt:'2026-12-01T12:00:05Z'}); await flush();
  assert.equal(s.view.snapshot.score.home,2);
  s.requests[1].reply(batch([action])); await flush();
  assert.equal(s.view.snapshot.score.home,2);
  assert.equal(s.view.match.plays.length,1);
  fire(s,s.feed.playTimer);
  const late=s.requests.at(-1);
  s.feed.select('777777');
  assert.equal(late.signal.aborted,true);
  late.reply(batch([action])); await flush();
  assert.equal(s.view.match,null);
  s.feed.dispose();
});

test('a missing summary clock can use the current period only, without mutating the score feed', async () => {
  const s=setup(), m=splitFixture(s);
  m.status={...m.status,state:'in',period:1,clock:0,displayClock:"0'"};
  s.feed.select(m.id);
  s.requests[0].reply(m); await flush();
  s.requests[1].reply(batch([{...action,totalClock:2760,displayClock:"45'+1'"}])); await flush();
  assert.equal(s.view.snapshot.clockLabel,"45'+1'");
  assert.equal(s.view.match.status.displayClock,"0'");
  fire(s,s.feed.matchTimer);
  s.requests.at(-1).reply({...m,status:{...m.status,period:2}}); await flush();
  assert.equal(s.view.snapshot.clockLabel,"0'");
  s.feed.dispose();
});

test('incremental events survive corrections, invalid cursor, stale batches, full calibration and replay', async () => {
  let now=100000;
  const s=setup(class extends Date {static now(){return now;}}), m=splitFixture(s);
  s.feed.select(m.id); s.requests[0].reply(m); await flush();
  s.requests[1].reply(batch([action])); await flush();
  async function send(data){
    fire(s,s.feed.playTimer);
    const req=s.requests.at(-1);
    req.reply(data); await flush();
    return req.url;
  }
  const second={...action,id:'b',totalClock:15};
  assert.match(await send(batch([second],{offset:1,count:2,base:'v1',revision:'v2'})),/since=v1/);
  assert.deepEqual(Array.from(s.view.match.plays,p=>p.id),['a','b']);
  await send(batch([],{offset:1,count:1,base:'v2',revision:'v3'}));
  assert.equal(s.view.match.plays.length,1);
  await send(batch([second],{fetchedAt:'2026-12-01T11:59:00Z'}));
  assert.equal(s.view.match.plays[0].id,'a');
  await send(batch([],{offset:1,count:1,base:'wrong'}));
  assert.ok(s.view.match.playsError);
  assert.equal(s.view.match.plays.length,1);
  assert.equal(s.feed.failures,0);
  assert.doesNotMatch(await send(batch([second])),/since=/);
  assert.equal(s.view.match.playsError,null);
  now+=60000;
  assert.doesNotMatch(await send(batch([action])),/since=/);
  await send(batch([],{stale:true}));
  assert.equal(s.view.match.plays.length,1);
  fire(s,s.feed.playTimer);
  const pending=s.requests.at(-1);
  await s.feed.playReplay(':demo');
  assert.equal(pending.signal.aborted,true);
  pending.reply(batch([action]));await flush();
  assert.equal(s.view.mode,'replay');
  assert.equal(s.timers.size,0);
  s.feed.dispose();
});

test('delayed views release in order, clear on selection, and never mask immediate mode', async () => {
  const s=setup(), m=splitFixture(s);
  s.feed.setDelay(15);
  s.feed.select(m.id);s.requests[0].reply(m);await flush();
  s.requests[1].reply(batch([action]));await flush();
  assert.equal(s.view.match,null);
  const [first,next]=s.feed.delayed;
  assert.equal(s.delays.get(first),15000);
  fire(s,first);assert.equal(s.view.match.plays.length,0);
  s.feed.setDelay(0);
  assert.ok(!s.timers.has(next));
  assert.equal(s.view.match,null);
  s.requests.at(-1).reply(m);await flush();
  assert.equal(s.view.match.id,m.id);
  s.feed.dispose();
});

test('break slows both channels and full-time stops after one further calibration', async () => {
  const s=setup(class extends Date { static now(){return 100000;} }),m=splitFixture(s);
  m.status.name='STATUS_HALFTIME';
  s.feed.select(m.id);s.requests[0].reply(m);await flush();
  s.requests[1].reply(batch([action]));await flush();
  assert.equal(s.delays.get(s.feed.matchTimer),15000);
  assert.equal(s.delays.get(s.feed.playTimer),15000);
  for (let i=0;i<2;i++){
    fire(s,s.feed.matchTimer);
    s.requests.at(-1).reply({...m,status:{...m.status,state:'post',name:'STATUS_FULL_TIME'}});await flush();
    assert.doesNotMatch(s.requests.at(-1).url,/since=/);
    s.requests.at(-1).reply(batch([action]));await flush();
  }
  assert.equal(s.timers.size,0);
  assert.equal(s.view.match.status.state,'post');
  s.feed.dispose();
});

test('the live pitch switches identities in place and the log distinguishes restarts from goals', () => {
  const s = setup();
  const match = s.createReplayMatch(fixture);
  match.status.state = 'in';
  const engine = s.feed.engine;
  engine.setMatch(match,true);
  const pos = {x:23,y:45};
  engine.players[1].pos = {...pos};
  const home = match.lineups.home;
  const onField = home.starters.map((p,i)=>i===1 ? {...p,id:'added',name:'Sub',jersey:'24'} : p);
  engine.setMatch({...match,lineups:{...match.lineups,home:{...home,onField}}},true);
  assert.equal(engine.players[1].id,'added');
  assert.deepEqual({...engine.players[1].pos},pos);
  const timeline = ['goal-kick','assists-shot','penalty-missed','penalty-goal'].map((type,i)=>({
    id:String(i),type,typeText:type,teamId:match.home.id,totalClock:i,displayClock:"45'",playerName:'A',
    penalty:type.startsWith('penalty'),goal:type==='penalty-goal',
  }));
  const rows = s.keyMoments({...match,timeline});
  assert.equal(rows.length,2);
  assert.equal(rows[0].score,null);
  assert.equal(rows[1].score.home,1);
});

test('live clock and corrected score reach the capsule without a canvas frame', async () => {
  const s = setup();
  const match = s.createReplayMatch({ ...fixture, id: '123456' });
  s.feed.select(match.id);
  s.requests[0].reply(match);
  await flush();
  // The window published its last frame before the user closed it.
  s.view.snapshot = s.feed.engine.snapshot();
  const poll = [...s.timers.values()][0];
  poll();
  s.requests[1].reply({
    ...match, home: { ...match.home, score: 1 },
    status: { ...match.status, displayClock: "45'+8'" },
  });
  await flush();
  assert.equal(s.view.snapshot.clockLabel, "45'+8'");
  assert.equal(s.view.snapshot.score.home, 1);
  s.feed.dispose();
});

test('late live response cannot overwrite replay or restart live polling', async () => {
  const s = setup(); s.feed.select('123456');
  const pending = s.feed.playReplay('demo');
  s.requests[1].reply(fixture); await pending;
  const engine = s.feed.engine;
  s.requests[0].reply({ id: 'old' }); await flush();
  assert.equal(s.view.mode, 'replay'); assert.equal(s.view.match, null);
  assert.equal(s.feed.engine, engine); assert.equal(s.timers.size, 0);
});

test('last replay selection wins when responses arrive out of order', async () => {
  const s = setup(); const first = s.feed.playReplay('first'); const second = s.feed.playReplay('second');
  assert.equal(s.requests[0].signal.aborted, true);
  s.requests[1].reply({ ...fixture, title: 'Second' }); await second;
  s.requests[0].reply({ ...fixture, title: 'First' }); await first;
  assert.equal(s.view.replayTitle, 'Second');
});

test('a damaged replay keeps the previous selection playable and reports recovery', async () => {
  const s = setup();
  await s.feed.playReplay(':demo');
  const previous = s.playback.file;
  const pending = s.feed.playReplay('broken');
  s.requests[0].reply({ ...fixture, frames: [42] });
  await pending;
  assert.equal(s.playback.file, previous);
  assert.match(s.view.replayError, /重新转换/);
  await s.feed.playReplay(':demo');
  assert.equal(s.view.replayError, undefined);
});

test('switching back to live invalidates an unfinished replay request', async () => {
  const s = setup(); const pending = s.feed.playReplay('demo'); s.feed.select('123456');
  s.requests[0].reply(fixture); await pending;
  assert.equal(s.view.mode, 'live'); assert.equal(s.playback.file, null);
  s.feed.dispose();
});

test('disposed plugin ignores pending replay response', async () => {
  const s = setup(); const pending = s.feed.playReplay('demo'); s.feed.dispose();
  s.requests[0].reply(fixture); await pending;
  assert.equal(s.playback.file, null); assert.equal(s.timers.size, 0);
});

test('reselecting a match ignores an earlier request for that same match', async () => {
  const s = setup(); s.feed.select('123456'); s.feed.select('123456');
  s.requests[0].reply({ id: 'invalid-old-response' }); await flush();
  assert.equal(s.view.match, null); assert.equal(s.timers.size, 0); s.feed.dispose();
});

test('entering replay clears the scheduled match poll', async () => {
  const s = setup(); const initial = s.feed.playReplay('demo');
  s.requests[0].reply(fixture); await initial;
  const match = { ...s.feed.engine.match, id: '123456' };
  s.feed.select('123456'); s.requests[1].reply(match); await flush();
  assert.equal(s.timers.size, 1);
  const pending = s.feed.playReplay('demo');
  assert.equal(s.timers.size, 0);
  s.requests[2].reply(fixture); await pending;
  assert.equal(s.view.mode, 'replay'); assert.equal(s.timers.size, 0);
});

test('switching to replay aborts the outstanding live HTTP request', async()=>{
 const s=setup();s.feed.select('123456');const signal=s.requests[0].signal;assert.equal(signal.aborted,false);
 const pending=s.feed.playReplay('demo');assert.equal(signal.aborted,true);s.requests[1].reply(fixture);await pending;s.feed.dispose();
});
test('an older fetched snapshot cannot rewind match state', async()=>{
 const s=setup();s.feed.select('123456');const m=s.createReplayMatch({...fixture,id:'123456'});m.fetchedAt='2026-11-12T01:00:10Z';
 s.requests[0].reply(m);await flush();const timer=[...s.timers.values()][0];timer();
 s.requests[1].reply({...m,fetchedAt:'2026-11-12T01:00:00Z',home:{...m.home,score:9}});await flush();
 assert.equal(s.view.match.home.score,0);s.feed.dispose();
});
test('failed event refresh preserves last known positions and reports degradation',async()=>{
 const s=setup();s.feed.select('123456');const m=s.createReplayMatch({...fixture,id:'123456'});m.plays=[{id:'p',totalClock:10,period:1,type:'pass',x:20,y:30,x2:null,y2:null}];
 s.requests[0].reply(m);await flush();[...s.timers.values()][0]();s.requests[1].reply({...m,plays:[],playsError:'timeout'});await flush();
 assert.equal(s.view.match.plays.length,1);
 assert.match(s.liveQuality(s.view),/事件暂不可用/);
 assert.equal(s.feed.failures,0,'a successful summary must retain normal score polling');
 s.feed.dispose();
});


test('own-goal log uses reported score and ESPN beneficiary without reversing twice', () => {
  const {keyMoments}=setup();
  const goals=Array.from({length:7},(_,i)=>({id:String(i),totalClock:i*60,displayClock:String(i+1),type:i===6?'own-goal':'goal',typeText:i===6?'Own Goal':'Goal',goal:true,teamId:'a',playerName:'Player '+i}));
  const match={home:{id:'h'},away:{id:'a'},source:{provider:'ESPN'},timeline:goals,plays:[]};
  assert.equal(keyMoments(match).at(-1).score.home,0);
  assert.equal(keyMoments(match).at(-1).score.away,7);
  match.timeline=[goals[6]];
  match.plays=[{id:'6',homeScore:0,awayScore:7}];
  assert.equal(keyMoments(match).at(-1).score.away,7);
  assert.equal(keyMoments(match).at(-1).score.home,0);
});

test('summary and positions agree on goals, saves, blocks, VAR and shootout results',()=>{
  const s=setup(),m=splitFixture(s);
  m.source.provider='ESPN';
  const event=(type,t,extra={})=>({...action,id:type+t,totalClock:t,type,teamId:'h',displayClock:"2'",playerName:'9',...extra});
  const goal=event('goal',90,{goal:true});
  m.timeline=[goal,{...goal,id:'detail-1',period:0},event('substitution',92,{sub:true,incomingId:'43',outgoingName:'8'})];
  m.plays=[{...goal,playerName:'Other spelling',homeScore:1,awayScore:0},event('shot-blocked',91),
    event('save',91,{playerName:'0'}),event('save',92,{playerName:'1'}),event('assists-shot',92,{shot:true}),
    event('var---referee-decision-cancelled',94),event('deleted-after-review',95,{goal:true}),
    event('score-correction',96),event('penalty-goal',97,{goal:true,shootout:true}),
    event('penalty-missed',98,{penalty:true,shootout:true})];
  const rows=s.keyMoments(m);
  assert.deepEqual(Array.from(rows,r=>r.kind),['goal','blocked','save','sub','block','overturned','correction','scored','failed']);
  assert.deepEqual(Array.from(rows.filter(r=>r.score),r=>r.score.home),[1]);
  assert.equal(s.analysisFor(m).shots.length,2);
});

test('shot map omits unlocated attempts and trend uses only the current period and unique attacking actions',()=>{
  const s=setup(),m=splitFixture(s);
  m.status.period=2;
  m.status.clock=3550;
  const p={...action,teamId:'h',totalClock:3500,period:2,x:75};
  m.plays=[p,p,{...p,id:'last',x:25,teamId:'a',type:'shot-on-target'},
    {...p,id:'other',type:'shot-off-target',x:null},{...p,id:'old',period:1},
    {...p,id:'prior',totalClock:3200},{...p,id:'early',totalClock:2100}];
  const {shots,trend}=s.analysisFor(m);
  assert.equal(shots.length,1);
  assert.deepEqual(Array.from(trend,t=>[t.home,t.away,t.observed]),[[0,0,false],[1,0,true],[1,1,true]]);
});

test('a clip is bounded to its period, independent of live updates, and cleared on return, switch and dispose',async()=>{
  const s=setup(),m=splitFixture(s);
  m.splitPlays=false;
  const end={...action,id:'shot',totalClock:100,period:2,type:'shot-on-target',x:82,x2:98,y2:50};
  m.status.period=2;
  m.plays=[{...action,id:'other-half',totalClock:95},...Array.from({length:100},(_,i)=>({
    ...action,id:'p'+i,period:2,totalClock:88+i/10})),end,{...end,id:'later',type:'pass',totalClock:105}];
  s.feed.select(m.id);s.requests[0].reply(m);await flush();
  const row=s.keyMoments(m)[0];
  s.feed.reviewMoment(row);
  const review=s.view.review;
  assert.equal(review.actions.length,64);
  assert.ok(review.actions.every(p=>p.period===2 && p.totalClock<=100));
  assert.ok(review.duration<=15);
  assert.equal(review.engine.match.plays.length,1);
  assert.notEqual(review.engine,s.feed.engine);
  const tick=s.feed.pollMatch();
  s.requests.at(-1).reply({...m,home:{...m.home,score:1}});
  await tick;
  assert.equal(s.view.snapshot.score.home,1);
  assert.equal(s.view.review,review);
  assert.equal(review.advance(review.duration+1),true);
  assert.equal(review.engine.lastEvent.id,'shot');
  s.feed.showTab('pitch');
  assert.equal(s.view.review,undefined);
  assert.equal(s.feed.engine.lastEvent.id,'later');
  s.feed.reviewMoment(row);
  s.feed.select('555555');
  assert.equal(s.view.review,undefined);
  s.requests.at(-1).reply({...m,id:'555555'});await flush();
  s.feed.reviewMoment(row);
  assert.ok(s.view.review);
  s.feed.dispose();
  assert.equal(s.view.review,undefined);
  assert.equal(s.feed.engine.match,null);
});

test('buffering cannot expose a clip early and a corrected action invalidates an active review',async()=>{
  const s=setup(),m=splitFixture(s);
  m.splitPlays=false;
  m.plays=[{...action,type:'goal',goal:true}];
  m.home.score=1;
  s.feed.setDelay(15);
  s.feed.select(m.id);s.requests[0].reply(m);await flush();
  const row=s.keyMoments(m)[0];
  s.feed.reviewMoment(row);
  assert.equal(s.view.review,undefined);
  fire(s,[...s.feed.delayed][0]);
  s.feed.reviewMoment(row);
  assert.ok(s.view.review);
  const next=s.feed.pollMatch();
  s.requests.at(-1).reply({...m,plays:[],home:{...m.home,score:0}});await next;
  assert.equal(s.view.correction,undefined);
  assert.ok(s.view.review);
  fire(s,[...s.feed.delayed][0]);
  assert.match(s.view.correction,/1–0 → 0–0/);
  assert.equal(s.view.review,undefined);
  s.feed.dispose();
});

test('a delayed positions response cannot restore a withdrawn goal or inflate the shot map',()=>{
  const s=setup(),m=splitFixture(s);
  const goal={...action,teamId:'h',goal:true,type:'goal'};
  m.plays=[goal];
  m.home.score=1;
  assert.equal(s.keyMoments(m).length,1);
  m.home.score=0;
  assert.equal(s.keyMoments(m).length,0);
  assert.equal(s.analysisFor(m).shots.length,0);
});

test('split score and coordinates, duplicate goals, correction, then final detail after delisting', async () => {
  const s = setup();
  const match = s.createReplayMatch({ ...fixture, id: '123456' });
  const position = { id: 'p', order: 1, totalClock: 2700, period: 1, type: 'pass', x: 30, y: 40, x2: null, y2: null };
  match.plays = [position];
  s.feed.select(match.id);
  s.requests[0].reply(match);
  await flush();
  async function detail(data) {
    const pending = s.feed.pollMatch();
    s.requests.at(-1).reply(data);
    await pending;
  }
  const second = { ...match, status: { ...match.status, period: 2, displayClock: "46'" },
    home: { ...match.home, score: 1 }, fetchedAt: '2026-11-20T10:00:00Z' };
  await detail(second);
  assert.equal(s.view.snapshot.score.home, 1);
  assert.match(s.liveQuality(s.view), /等待下半场位置数据/);
  assert.equal(s.keyMoments(s.view.match).length, 0);
  const goal = { ...position, id: 'g', playerName: 'Scorer', jersey: '9', typeText: 'Goal', type: 'goal', goal: true, teamId: match.home.id, period: 2,
    totalClock: 2780, displayClock: "46'", homeScore: 1, awayScore: 0 };
  const aligned = { ...second, timeline: [goal, goal], plays: [goal, position, goal] };
  await detail(aligned);
  assert.match(s.liveQuality(s.view), /最近位置 46'/);
  assert.equal(s.keyMoments(s.view.match).length, 1);
  assert.equal(s.keyMoments(s.view.match)[0].score.home, 1);
  const corrected = { ...second, home: match.home, fetchedAt: '2026-11-20T10:00:10Z' };
  await detail(corrected);
  await detail(aligned);
  assert.equal(s.view.snapshot.score.home, 0);
  assert.equal(s.keyMoments(s.view.match).length, 0);
  const list = s.feed.pollLive();
  s.requests.at(-1).reply({ matches: [] });
  await list;
  assert.equal(s.view.selectedId, match.id);
  await detail({ ...corrected, status: { ...second.status, state: 'post', displayClock: "90'+5'" },
    away: { ...match.away, score: 2 } });
  s.feed.engine.tick(1);
  assert.equal(s.feed.engine.snapshot().clockLabel, "终场 · 90'+5'");
  assert.equal(s.feed.engine.snapshot().score.away, 2);
  assert.equal(s.feed.engine.playing, false);
  s.feed.dispose();
});
