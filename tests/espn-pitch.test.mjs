import test from 'node:test';
import assert from 'node:assert/strict';
import {getMatch,getScoreboard} from '../plugin/host/sources/espn.js';

test('use league metadata for schedule filters even when both seasons share a slug',async t=>{
  const events=['1','2'].map(id=>({id,uid:'s:1~l:'+id+'~e:3',season:{slug:'regular-season'},
    competitions:[{competitors:[{team:{id:'h'}},{team:{id:'a'}}]}]}));
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({events,leagues:[{id:1,name:'League A'}]})}));
  const board=await getScoreboard('20261214');
  assert.deepEqual(board.matches.map(m=>m.leagueName),['League A','联赛 2']);
});

function fixture(t, roster, events = []) {
  const summary = { header: { competitions: [{ status: { type: { state: 'in' }, period: 2 },
    competitors: [{id:'1', homeAway:'home'}, {id:'2', homeAway:'away'}] }] },
    rosters: [{homeAway:'home', roster}], keyEvents: events };
  t.mock.method(globalThis, 'fetch', async url => ({ok:true, json:async () =>
    String(url).includes('/summary?') ? summary : {items:events}}));
  return summary;
}

const squad = () => Array.from({length:14}, (_, i) => ({
  athlete: {id:String(i+1), displayName:'Player '+(i+1)}, jersey:String(i+1),
  position: {abbreviation:i === 0 ? 'G' : i >= 11 ? 'SUB' : 'M'},
  starter:i < 11, formationPlace:i+1,
}));
const sub = (id, time, incoming, outgoing) => ({
  id, clock:{value:time}, type:{type:'substitution'}, team:{id:'1'},
  participants:[incoming,outgoing].map(n=>({athlete:{id:String(n),displayName:'Player '+n}})),
});

test('live XI follows simultaneous and chained substitutions, duplicates and corrections without altering the starters', async t => {
  const first = sub('a', 100, 12, 2);
  const data = fixture(t, squad(), [sub('c',200,14,12), first, sub('b',100,13,3), first]);
  const {lineups} = await getMatch('123456');
  const {starters, onField} = lineups.home;
  assert.equal(new Set(onField.map(p=>p.id)).size,11);
  for (const [out, entry] of [['2','14'],['3','13']]) {
    const index = starters.findIndex(p=>p.id===out);
    assert.equal(onField[index].id,entry);
    assert.equal(onField[index].jersey,entry);
    assert.equal(onField[index].positionAbbr,starters[index].positionAbbr);
    assert.equal(onField[index].slotX,starters[index].slotX);
    assert.equal(onField[index].slotY,starters[index].slotY);
  }
  assert.equal(lineups.away.synthetic,true);
  data.keyEvents = [sub('a',100,13,2)];
  const corrected = (await getMatch('123456')).lineups.home.onField;
  assert.ok(corrected.some(p=>p.id==='3') && !corrected.some(p=>p.id==='14'));
});

test('roster flags distinguish false objects and do not pair ambiguous substitutions', async t => {
  const roster = squad();
  roster[1].subbedOut = {didSub:false};
  roster[2].subbedOut = true;
  roster[11].subbedIn = {didSub:true};
  fixture(t, roster);
  const lineup = (await getMatch('123456')).lineups.home;
  assert.equal(lineup.starters.find(p=>p.id==='2').subbedOut,false);
  assert.ok(lineup.onField.some(p=>p.id==='12'));
  roster[3].subbedOut = true;
  roster[12].subbedIn = true;
  const uncertain = (await getMatch('123456')).lineups.home;
  assert.deepEqual(uncertain.onField,uncertain.starters);
  assert.equal(uncertain.lineupPending,true);
});

test('same-time substitute chains work with partial rosters and never copy the away team to the home side', async t => {
  const roster = squad().slice(1);
  const events = [sub('a',90,13,12),sub('b',90,12,2)];
  for (const event of events) event.team.id = '2';
  const data = fixture(t, [...roster,roster[0]], events);
  data.rosters[0].homeAway = 'away';
  const m = await getMatch('123456');
  assert.equal(m.lineups.home.synthetic,true);
  const away = m.lineups.away;
  assert.equal(away.lineupPending,true);
  assert.equal(away.onField.length,10);
  assert.equal(new Set(away.onField.map(p=>p.id)).size,10);
  assert.ok(away.onField.some(p=>p.id==='13'));
  assert.ok(!away.onField.some(p=>p.id==='2'||p.id==='12'));
});

const red = (id, time, player, type='red-card') => ({
  id, clock:{value:time}, type:{type,text:'Red Card'}, team:{id:'1'},
  participants:player==null?[]:[{athlete:{id:String(player),displayName:'Player '+player}}],
});

test('dismissed substitutes, bench cards and withdrawn cards rebuild the active team by identity', async t => {
  const card = red('r',200,12,'second-yellow-card');
  const data=fixture(t,squad(),[sub('s',100,12,2), card, card, red('bench',210,13),red('out',220,2)]);
  const home=async()=> (await getMatch('123456')).lineups.home;
  const short=await home();
  assert.equal(short.starters.length,11);
  assert.equal(short.onField.length,10);
  assert.equal(short.dismissedCount,1);
  assert.equal(short.lineupPending,false);
  assert.ok(!short.onField.some(p=>['2','12'].includes(p.id)));
  data.keyEvents.push(sub('invalid',230,14,12));
  assert.equal((await home()).onField.length,10);
  assert.equal((await home()).lineupPending,true);
  data.keyEvents=[sub('s',100,12,2),red('unknown',200,null)];
  const restored=await home();
  assert.ok(restored.onField.some(p=>p.id==='12'));
  assert.equal(restored.onField.length,11);
  assert.equal(restored.lineupPending,true);
  data.keyEvents.pop();
  assert.equal((await home()).lineupPending,false);
});

test('short-handed formation follows the reported rows and keeper changes never restore an eleventh player', async t=>{
  const roster=squad();
  roster[11].position.abbreviation='GK';
  const data=fixture(t,roster,[red('r',100,1),sub('s',130,12,4)]);
  data.rosters[0].formation='4-4-1';
  const home=async()=> (await getMatch('123456')).lineups.home;
  const short=await home();
  assert.equal(short.onField.length,10);
  assert.deepEqual(short.onField.filter(p=>p.positionAbbr==='GK').map(p=>p.id),['12']);
  const counts = team => [0,1,2,3].map(i=>team.onField.filter(p=>p.lineIndex===i && !/^G/.test(p.positionAbbr)).length);
  assert.deepEqual(counts(short),[4,4,1,0]);
  data.keyEvents[1].clock.value=100;
  data.rosters[0].formation='3-4-2';
  const sameMinute=await home();
  assert.deepEqual(counts(sameMinute),[3,4,2,0]);
  assert.ok(sameMinute.onField.some(p=>p.id==='12' && p.positionAbbr==='GK'));
  data.keyEvents=[];
  data.rosters[0].formation='4-2-3-1';
  assert.deepEqual(counts(await home()),[4,2,3,1]);
});

test('a richer card detail recovers the player ID, a normal yellow does not remove a player', async t=>{
  const card=red('red',100,3);
  const incomplete=structuredClone(card);
  delete incomplete.participants[0].athlete.id;
  const data=fixture(t,squad(),[incomplete,red('y',50,2,'yellow-card')]);
  data.header.competitions[0].details=[{...card,redCard:true}];
  const {lineups,timeline}=await getMatch('123456');
  assert.equal(timeline.filter(e=>e.red).length,1);
  assert.equal(lineups.home.lineupPending,false);
  assert.equal(lineups.home.onField.length,10);
  assert.ok(lineups.home.onField.some(p=>p.id==='2'));
  assert.ok(!lineups.home.onField.some(p=>p.id==='3'));
});

test('play and key-event classifications distinguish assists, restarts, attempts and goals', async t => {
  const cases = [
    ['assists-shot',false,false],['goal-kick',false,false],['shot-blocked',true,false],
    ['goal---header',true,true],['penalty-goal',true,true],['penalty-missed',true,false],
    ['penalty-saved',true,false],['penalty-awarded',false,false],['goal-disallowed',false,false],
  ];
  fixture(t, [], cases.map(([type],i)=>({type:{type},id:String(i)})));
  const match = await getMatch('123456');
  for (const events of [match.plays,match.timeline]) {
    assert.deepEqual(events.map(e=>[e.type,e.shot,e.goal]),cases);
  }
});

test('the host preserves xG precision, missing statistics and explicit shootout/VAR outcomes',async t=>{
  const events=['penalty-shootout-goal','shootout-missed','var---referee-decision-cancelled','goal-disallowed']
    .map((type,i)=>({type:{type},id:String(i+1),scoringPlay:i>=2}));
  const data=fixture(t,[],events);
  data.boxscore={teams:[{team:{id:'2'},statistics:[
    {name:'expectedGoals',displayValue:'0.87'},{name:'totalShots',value:0},{name:'possessionPct',displayValue:'42%'},
  ]},{team:{id:'1'},statistics:[
    {name:'expectedGoals',value:1.23},{name:'totalShots',displayValue:' '},{name:'possessionPct',value:58},
  ]}]};
  const m=await getMatch('123456');
  const stat=key=>m.stats.find(v=>v.key===key);
  assert.equal(stat('expectedGoals').homeDisplay,'1.23');
  assert.equal(stat('expectedGoals').awayDisplay,'0.87');
  assert.equal(stat('totalShots').home,null);
  assert.equal(stat('totalShots').away,0);
  assert.equal(stat('possessionPct').awayDisplay,'42%');
  for(const list of [m.timeline,m.plays]){
    assert.deepEqual(list.map(e=>[e.shootout,e.goal]),[[true,true],[true,false],[false,false],[false,false]]);
  }
});

test('ESPN match coordinates share a fixed pitch across possession and periods', async () => {
  const original=globalThis.fetch;
  const event=(id,team,type,t,xy,extra={})=>({id,team:{$ref:`https://example.test/teams/${{h:'1',a:'2',unknown:'3'}[team]}`},type:{type,text:type},clock:{value:t},period:{number:1},
    fieldPositionX:xy[0],fieldPositionY:xy[1],fieldPosition2X:xy[2],fieldPosition2Y:xy[3],...extra});
  const plays=[
    event('home','h','pass',10,[40,30,70,80]),
    event('away','a','pass',11,[30,20,25,30]),
    event('shot','a','shot-on-target',3020,[86,60,100,50],{period:{number:2}}),
    event('goal','h','goal',30,[90,40,100,50],{scoringPlay:true}),
    event('assist','h','assist',30,[null,null,null,null]),
    event('restart','a','pass',90,[50,50,40,45]),
    event('later-centre','a','pass',92,[50,50,42,40]),
    event('unknown','unknown','pass',95,[0,null,null,0]),
  ];
  const summary={header:{league:{slug:'test'},competitions:[{status:{type:{state:'in'},period:2},competitors:[
    {id:'1',homeAway:'home',team:{id:'1'}},{id:'2',homeAway:'away',team:{id:'2'}}]}]}};
  globalThis.fetch=async url=>({ok:true,json:async()=>String(url).includes('/summary?')?summary:{items:plays,pageCount:1}});
  try {
    const m=await getMatch('123456');const by=id=>m.plays.find(p=>p.id===id);
    const xy=p=>[p.x,p.y,p.x2,p.y2];
    assert.deepEqual(xy(by('home')),[40,30,70,80]);
    assert.deepEqual(xy(by('away')),[70,80,75,70]);
    assert.deepEqual(xy(by('shot')),[14,40,0,50]);
    assert.deepEqual(xy(by('unknown')),[0,null,null,0]);
    assert.equal(by('restart').restart,'kickoff-after-goal');
    assert.equal(by('later-centre').restart,undefined);
    assert.equal(by('restart').type,'pass');
  } finally {globalThis.fetch=original;}
});
