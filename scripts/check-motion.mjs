// Offline event-only simulation. Never feed measured future positions into live movement.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { placeLineup } from '../plugin/host/sources/formations.js';

const bundle = await build({ stdin: { contents: `
  export { MatchEngine } from './src/lib/engine';
  export { createReplayMatch, frameAt } from './src/replay/format';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm', platform: 'node' });
const { MatchEngine, createReplayMatch, frameAt } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const replay = JSON.parse(readFileSync('data/replay/metrica-sample-1-full.json', 'utf8'));
const csv = readFileSync('data/raw/sample-game-1/Sample_Game_1_RawEventsData.csv', 'utf8');
const { fps, periods, provenance, substitutions } = replay;
assert.equal(fps, 10);
assert.equal(provenance.ball, 'tracking');
assert.equal(substitutions.length, 6);
const sides = ['home', 'away'];
const distance = (a,b) => Math.hypot((a.x-b.x)*1.05, (a.y-b.y)*0.68);
const round = n => +n.toFixed(3);
const pct = (a,b) => round(100*a/b);
const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
const calibration = 300;
const match = createReplayMatch(replay);
const roster = Object.values(match.lineups).flatMap(l=>l.starters);
// Rank the initial XI using only the opening five minutes. Keep the same
// 4-4-2 template throughout, including replacements in the outgoing slots.
const initial = replay.players.map((p,i) => {
  const xs=[], ys=[];
  for (let f=0; f<calibration*fps; f+=fps) {
    const q=frameAt(replay,f).players[i];
    if(q.visible) { xs.push(p.teamId==='home'?q.x:100-q.x); ys.push(q.y); }
  }
  return {...roster[i],depth:median(xs),across:median(ys)};
}).filter(p=>Number.isFinite(p.depth));
for (const side of sides) {
  const xi=initial.filter(p=>p.id.startsWith(side+'-')).sort((a,b)=>a.depth-b.depth);
  assert.equal(xi.length,11);
  const ordered=[xi[0],...[[1,5],[5,9],[9,11]].flatMap(([i,j])=>xi.slice(i,j).sort((a,b)=>a.across-b.across))];
  match.lineups[side].onField=placeLineup(ordered.map((p,i)=>({...p,
    positionAbbr:i===0?'GK':i<5?'D':i<9?'M':'F',formationPlace:String(i+1)})), '4-4-2');
}

const rotate = (v,period) => period===2 ? 100-v : v;
const orient = (p,period) => ({ x:rotate(p.x,period), y:rotate(p.y,period) });
const rows = csv.trim().split(/\r?\n/).slice(1);
const excluded = { noStart:0, period:0, identity:0, noBall:0 };
const events=[];
const metrics={};
function record(key,value) {
  assert.ok(Number.isFinite(value),key);
  (metrics[key]??=[]).push(value);
}
for (const [order,row] of rows.entries()) {
  const [side,kind,sub,half,frame,time,,,player,,sx,sy,ex,ey]=row.split(',');
  const period=+half, teamId=side.toLowerCase();
  const t=+time-provenance.sourceStartSeconds;
  assert.ok(Math.abs(+frame/provenance.sourceFps-Number(time))<0.01);
  const index=Math.round(t*fps);
  const xy=v=>v && Number.isFinite(+v)?rotate(+v*100,period):null;
  if(xy(sx)==null || xy(sy)==null) {excluded.noStart++;continue;}
  if(periods[index]!==period) {excluded.period++;continue;}
  const measured=frameAt(replay,index);
  const actor=measured.players.find(p=>p.id===teamId+'-'+player && p.visible);
  if(!actor) {excluded.identity++;continue;}
  if(!measured.ball) {excluded.noBall++;continue;}
  const type=kind==='FAULT RECEIVED'?'foul':kind.toLowerCase().replaceAll(' ','-');
  const event={id:String(order),order,totalClock:t,period,type,teamId,playerName:player,
    jersey:player.slice(6),x:xy(sx),y:xy(sy),x2:xy(ex),y2:xy(ey),shot:kind==='SHOT',goal:sub.includes('GOAL')};
  record('anchorError',distance(event,orient(measured.ball,period)));
  events.push(event);
}
events.sort((a,b)=>a.totalClock-b.totalClock || a.order-b.order);
assert.equal(events.length+Object.values(excluded).reduce((a,b)=>a+b),rows.length);
assert.ok(events.length>1000 && median(metrics.anchorError)<2,'Check time and pitch alignment');
const engine = new MatchEngine();
const span = (points,axis) => {
  const values=points.map(p=>p[axis]);
  return (Math.max(...values)-Math.min(...values))*(axis==='x'?1.05:0.68);
};
let cursor=0, subIndex=0, previous, pairs=0, overlaps=0, closePairs=0, directions=0, correct=0;
const frames=[0,0], clips=[];
const sampled=new Set();
for (let f=0; f<periods.length; f++) {
  const seconds=f/fps, period=periods[f];
  let changed=false;
  while(substitutions[subIndex]?.time<=seconds) {
    const change=substitutions[subIndex++];
    const slot=match.lineups[change.teamId].onField.find(p=>p.id===change.out);
    const {id,jersey,name}=roster.find(p=>p.id===change.in);
    Object.assign(slot,{id,jersey,name,shortName:name});
    changed=true;
  }
  while(events[cursor]?.totalClock<=seconds+1e-7) {
    match.plays.push(events[cursor++]);
    changed=true;
  }
  if(changed) {
    match.status={...match.status,period,clock:seconds};
    match.plays=match.plays.slice(-8);
    engine.setMatch(match,true);
  }
  const event=match.plays.at(-1);
  if(!event) continue;
  if(f%5===0 && seconds>=calibration && event.period===period && seconds-event.totalClock<=3) {
    const ref=frameAt(replay,f);
    const positions=new Map(ref.players.filter(p=>p.visible).map(p=>[p.id,orient(p,period)]));
    if(ref.ball && engine.ballOpacity>0 && engine.players.length===22 && engine.players.every(p=>positions.has(p.id))) {
      sampled.add(event.id);
      frames[period-1]++;
      const ball=orient(ref.ball,period), drawn={...engine.ball.pos};
      const delta=distance(ball,drawn);
      record('ballError',delta);
      record('ballHalf'+period,delta);
      const predicted=new Map(engine.players.map(p=>[p.id,{...p.pos}]));
      const consecutive=previous?.f===f-5 && previous.period===period;
      if(consecutive && previous.event===event.id && Math.abs(ball.x-previous.ball.x)*1.05>=1) {
        directions++;
        if((ball.x-previous.ball.x)*(drawn.x-previous.drawn.x)>0) correct++;
      }
      const errors=[];
      engine.players.forEach((p,i)=>{
        const actual=positions.get(p.id);
        const error=distance(p.pos,actual);
        record('playerError',error);
        record('playerHalf'+period,error);
        errors.push(error);
        if(consecutive && previous.predicted.has(p.id)) {
          record('speed',distance(p.pos,previous.predicted.get(p.id))*2);
          record('realSpeed',distance(actual,previous.positions.get(p.id))*2);
        }
        for(let j=0;j<i;j++) {
          pairs++;
          const separation=distance(p.pos,engine.players[j].pos);
          if(separation<1.5) overlaps++;
          if(separation<4) closePairs++;
        }
      });
      for(const side of sides) {
        const field=engine.players.filter(p=>p.side===side && p.role!=='GK');
        for(const axis of ['x','y']) {
          const actual=span(field.map(p=>positions.get(p.id)),axis);
          const estimate=span(field.map(p=>p.pos),axis);
          record(axis==='x'?'depthError':'widthError',Math.abs(actual-estimate));
        }
      }
      if(event.shot && !clips.some(c=>c.period===period)) clips.push({period,seconds,ball:round(delta),players:round(median(errors))});
      previous={f,period,event:event.id,ball,drawn,positions,predicted};
    }
  }
  for(let i=0;i<3;i++) engine.tick(1/30);
}
assert.equal(subIndex,substitutions.length);
assert.ok(frames.every(n=>n>1000) && directions>100);
const stats=Object.fromEntries(Object.entries(metrics).map(([name,values])=>{
  values.sort((a,b)=>a-b);
  return [name,[0.5,0.95].map(q=>round(values[Math.floor(values.length*q)]))];
}));
console.log(JSON.stringify({rows:rows.length,aligned:events.length,excluded,frames,sampled:sampled.size,
  stats,pairs,overlaps,closePairs,overlapPercent:pct(overlaps,pairs),directions,correct,directionPercent:pct(correct,directions),clips},null,2));

// Compare the same sample windows as 1.1.0. Changes to coverage require
// re-running the baseline rather than silently dropping difficult frames.
assert.deepEqual(frames,[2095,2679]);
assert.equal(directions,2498);
assert.equal(sampled.size,1158);
assert.ok(stats.ballError[0]<=2.5 && stats.ballError[1]<=13.214);
assert.ok(stats.playerError[0]<19.883 && stats.playerError[1]<45.693);
assert.ok(stats.depthError[0]<23.093 && stats.widthError[0]<=7.101);
assert.ok(overlaps<=33 && closePairs<=363 && correct>=1971);
