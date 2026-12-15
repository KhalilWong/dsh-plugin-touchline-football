import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {makeDemo} from '../src/replay/demo.mjs';

const {outputFiles}=await build({stdin:{contents:`
  export * from './plugin/src/calendar';
  export * from './src/replay/format';`,resolveDir:process.cwd()},
  platform:'node',bundle:true,write:false,format:'esm'});
const {kickoff,shiftDay,selectBoard,matchesQuery,playerTrail,validReplay,replayChapters}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

test('calendar rolls over local midnight, leap day, year and DST independently of source keys',()=>{
  assert.equal(shiftDay('20260101',-1),'20251231');
  assert.equal(shiftDay('20240228',1),'20240229');
  assert.equal(shiftDay('20260308',1),'20260309');
  const date='2026-12-31T16:00:00Z';
  assert.deepEqual(kickoff(date,'Asia/Shanghai'),{key:'20270101',time:'01/01 00:00'});
  assert.equal(kickoff(date,'UTC').key,'20261231');
  const row={date,id:'12',status:{state:'in'},leagueName:'Champions League',home:{name:'Manchester City'},away:{name:'Real Madrid'}};
  assert.equal(matchesQuery(row,'曼城 皇马'),true);
  assert.equal(matchesQuery(row,'chAMpions city'),true);
  assert.equal(matchesQuery(row,'阿森纳'),false);
  assert.equal(selectBoard([row,row],'明天','20261231','Asia/Shanghai',[]).length,1);
  assert.equal(selectBoard([row],'昨天','20270101','UTC',[]).length,1);
  assert.equal(selectBoard([row],'今天','20261231','Asia/Shanghai',[]).length,0);
  assert.deepEqual(selectBoard([row,{...row,id:'2'}],'最近','20261231','UTC',['2','12']).map(m=>m.id),['2','12']);
});

test('trails stop at gaps, substitutions and period boundaries and never jump ahead',()=>{
  const r=makeDemo();
  assert.equal(validReplay(r),true);
  assert.ok(replayChapters(r).some(c=>c.label.includes('射门')));
  assert.equal(playerTrail(r,55,0).length,41);
  r.frames[53*46]=null;
  assert.equal(playerTrail(r,55.5,0).length,2);
  r.periods=Array.from({length:300},(_,i)=>i<55?1:2);
  assert.equal(playerTrail(r,55,0).length,1);
  r.players[0].activeFrom=6;
  assert.equal(playerTrail(r,59,0).length,0);
  assert.equal(playerTrail(r,61,0).length,2);
  r.players[0].activeUntil=6.2;
  assert.equal(playerTrail(r,62,0).length,0);
  assert.equal(validReplay({...r,formatVersion:4}),false);
  assert.equal(validReplay({...r,chapters:[{seconds:32,label:'bad'}]}),false);
  assert.equal(validReplay({...r,players:[...r.players.slice(1),r.players[1]]}),false);
  assert.equal(validReplay({...r,duration:50}),false);
});
