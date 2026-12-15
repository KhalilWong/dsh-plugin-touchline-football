// Isolated synthetic fixture. Only the plugin's own window is captured.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const bundle=await build({
  stdin:{contents:`
    import { createRoot } from 'react-dom/client';
    import { apply } from './plugin/src/skin';
    import { createReplayMatch } from './src/replay/format';
    const m=createReplayMatch({id:'123456',title:'回看测试',source:'test',teams:[
      {id:'h',abbr:'主队',name:'模拟主队',color:'#edc46c'},
      {id:'a',abbr:'客队',name:'模拟客队',color:'#87bbff'}],
      players:Array.from({length:22},(_,i)=>({id:String(i+1),teamId:i<11?'h':'a',
        name:'测试球员 '+(i+1),jersey:String(i%11+1)}))});
    m.lineups.away.starters.forEach(p=>p.slotX=100-p.slotX);
    m.source.provider='模拟数据';
    m.status={...m.status,period:2,clock:4400,displayClock:"74'"};
    m.home.score=1;
    m.stats=['possessionPct','totalShots','shotsOnTarget','wonCorners','saves','expectedGoals'].map((key,i)=>{
      const home=[56,9,5,3,2,1.23][i],away=[44,5,2,2,4,null][i];
      return {key,home,away,homeDisplay:i?String(home):'56%',awayDisplay:i?String(away):'44%'};
    });
    const event=(t,type,x,y,x2,y2,teamId='h')=>({id:String(t),order:t,period:2,totalClock:t,
      displayClock:Math.ceil(t/60)+"'",type,typeText:type,teamId,playerName:'测试球员 9',jersey:'9',
      x,y,x2,y2,goal:type==='goal',shot:type.startsWith('shot')||type==='goal'});
    m.plays=[event(3550,'shot-off-target',19,61,0,80,'a'),event(3950,'shot-blocked',75,20,88,41),
      event(4388,'pass',32,55,46,75),event(4393,'pass',46,75,80,42),event(4400,'goal',80,42,100,48)];
    m.timeline=[m.plays.at(-1),{...event(4401,'yellow-card',null,null,null,null,'a'),yellow:true}];
    window.match=m;
    window.start=()=>apply({slots:{inject:(_,fn)=>fn(),register:(meta,C)=>{
      const el=document.body.appendChild(document.createElement('div'));
      createRoot(el).render(<C/>);
    }},effect:()=>{}});
  `,resolveDir:process.cwd(),loader:'tsx'},
  bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'text'},
  define:{'process.env.NODE_ENV':'"production"'},
});
const browser=await chromium.launch({executablePath:process.env.EDGE_PATH ||
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
try {
  const page=await browser.newPage({viewport:{width:1200,height:850}});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  let match,reads=0;
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(url.origin!=='http://review.test') return r.abort();
    if(url.pathname==='/') return r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
    const data=url.pathname.endsWith('/match')?(reads++,{...match,fetchedAt:new Date().toISOString()}):
      url.pathname.endsWith('/live')?{matches:[match]}:url.pathname.endsWith('/health')?{capabilities:{coordinates:true}}:{replays:[]};
    return r.fulfill({json:data});
  });
  await page.goto('http://review.test/');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  match=await page.evaluate(()=>window.match);
  await page.evaluate(()=>window.start());
  mkdirSync('tmp',{recursive:true});
  const panel=page.locator('.tl-window');
  const tab=name=>panel.getByRole('button',{name,exact:true}).click();
  const capture=name=>panel.screenshot({path:'tmp/review-'+name+'.png'});
  await panel.locator('.tl-ev--goal').waitFor();
  await tab('统计');
  assert.equal(await panel.locator('.tl-shotmap span').count(),3);
  assert.match(await panel.locator('.tl-stats').innerText(),/1\.23/);
  assert.equal(await panel.locator('.tl-compare').nth(5).locator('b').last().innerText(),'—');
  await capture('stats');
  await tab('阵容');
  assert.equal(await panel.locator('.tl-member').count(),22);
  await capture('lineups');
  await tab('事件');
  assert.equal(await panel.locator('.tl-ev--goal').count(),1);
  assert.ok(await panel.locator('.tl-ev--yellow').isDisabled());
  await capture('events');
  await panel.locator('.tl-ev--goal').click();
  await panel.getByText(/回看 · 事件推演/).waitFor();
  const canvas=panel.locator('canvas');
  const frame=()=>canvas.evaluate(c=>c.toDataURL());
  const first=await frame();
  await page.waitForTimeout(400);
  assert.notEqual(await frame(),first);
  assert.ok(await panel.getByRole('progressbar').evaluate(p=>p.max===15 && p.value>0));
  match.home.score=2;
  match.status.displayClock="75'";
  match.plays.push({...match.plays[2],id:'new',totalClock:4450,x:15});
  await page.waitForFunction(()=>document.querySelector('.tl-pill .tl-score')?.textContent==='2–0');
  assert.equal(await panel.locator('.tl-vs b').innerText(),'2–0');
  await capture('pitch');
  await tab('返回直播');
  assert.equal(await panel.locator('.tl-clock').innerText(),"75'");
  assert.equal(await panel.locator('.tl-vs b').innerText(),'2–0');
  await panel.locator('.tl-ev--goal').click();
  match.home.score=0;
  match.plays=match.plays.filter(p=>!p.goal);
  match.timeline=match.timeline.filter(p=>!p.goal);
  await panel.locator('.tl-live-quality strong').waitFor();
  assert.equal(await panel.locator('.tl-ev--goal').count(),0);
  assert.equal(await panel.getByText('返回直播').count(),0);
  await tab('事件');
  await panel.locator('.tl-ev--blocked').click();
  await panel.getByText('返回直播').waitFor({state:'visible'});
  await panel.getByText('返回直播').waitFor({state:'detached',timeout:8000});
  await panel.getByTitle('切换窗口尺寸').click();
  await panel.getByTitle('切换窗口尺寸').click();
  await tab('统计');
  assert.ok(await panel.locator('.tl-panel').evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.deepEqual(errors,[]);
  console.log({reads,liveDuringReview:true,returnToLive:true,correction:true,autoReturn:true,errors});
} finally { await browser.close(); }
