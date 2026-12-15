import assert from 'node:assert/strict';
import {mkdirSync,readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {makeDemo} from '../src/replay/demo.mjs';

const bundle=await build({
  stdin:{contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {apply,playback} from './plugin/src/skin';
    import {createReplayMatch} from './src/replay/format';
    import {makeDemo} from './src/replay/demo.mjs';
    import {MatchEngine} from './src/lib/engine';
    const draw=MatchEngine.prototype.draw;
    window.draws=0;
    MatchEngine.prototype.draw=function(...args){window.draws++;return draw.apply(this,args);};
    window.inspect=()=>({seconds:playback.index/playback.file.fps,playing:playback.playing,draws:window.draws});
    window.fixture=createReplayMatch(makeDemo());
    apply({slots:{inject:(_,fn)=>fn(),register:(meta,C)=>{
      const el=document.createElement('div');document.body.append(el);
      if(meta.name==='conversation.composer.dock') el.style.cssText='position:fixed;right:10px;bottom:20px';
      createRoot(el).render(React.createElement(C));
    }},effect:fn=>fn()});`,resolveDir:process.cwd(),loader:'tsx'},
  bundle:true,write:false,jsx:'automatic',format:'iife',platform:'browser',loader:{'.css':'text'},
  define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'observation',setup(b){b.onLoad({filter:/skin\.tsx$/},arg=>({
    contents:readFileSync(arg.path,'utf8')+'\nexport {playback};',loader:'tsx'}));}}],
});
const browser=await chromium.launch({executablePath:process.env.EDGE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
try {
  mkdirSync('tmp',{recursive:true});
  const page=await browser.newPage({viewport:{width:1220,height:850},timezoneId:'UTC'});
  // Both UTC and Shanghai must start on the same calendar day. Keep the
  // animation clock running so the speed checks below still measure real time.
  const today='2026-12-15';
  await page.clock.setFixedTime(new Date(today+'T08:00:00Z'));
  page.setDefaultTimeout(7000);
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  let games=[];
  await page.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url());
    requests.push([req.method(),url.host,url.pathname,url.search]);
    if(url.host!=='controls.test') return route.abort();
    const p=url.pathname;
    if(p==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><body style="background:#202321"><textarea></textarea></body>'});
    const json=p.endsWith('/match')?games.find(m=>m.id===url.searchParams.get('id')):
      p.endsWith('/scoreboard')?{matches:games}:p.endsWith('/replays')?{replays:[]}:p.endsWith('/health')?{capabilities:{coordinates:true}}:{matches:[]};
    return route.fulfill({json});
  });
  await page.goto('http://controls.test/');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const fixture=await page.evaluate(()=>window.fixture);
  games=['Arsenal','Barcelona','Manchester City'].map((name,i)=>({...fixture,id:String(900000+i),
    date:today+(i===1?'T19:30:00Z':'T07:30:00Z'),leagueName:i===1?'La Liga':'Premier League',
    home:{...fixture.home,name,shortName:name,abbr:['ARS','BAR','MCI'][i],score:i},
    away:{...fixture.away,name:'Liverpool',shortName:'Liverpool',abbr:'LIV'}}));
  const panel=page.locator('.tl-window'), menu=page.getByRole('menu');
  const open=()=>page.locator('.tl-pill__menu').click();
  const button=name=>page.getByRole('button',{name,exact:true});
  const label=name=>page.getByLabel(name,{exact:true});
  const inspect=()=>page.evaluate(()=>window.inspect());
  const rows=menu.getByRole('menuitemradio');
  // A tab switch can briefly filter the previous board before the effect
  // clears it. Wait for a new request and the completed render, even when
  // yesterday's response already contained a matching team.
  const selectDay=async(name,date)=>{
    const loaded=page.waitForResponse(r=>r.url().endsWith('/scoreboard?date='+date) && r.ok());
    await button(name).click();
    await loaded;
    await page.waitForFunction(()=> {
      const menu=document.querySelector('.tl-menu');
      return menu?.querySelector('[role="menuitemradio"]') && !menu.textContent.includes('读取赛程中');
    });
    assert.equal(await menu.getByText(/部分赛程未更新/).count(),0);
  };
  // A draft in DSH 0.3 has a composer but no session slot. Simulate its
  // appearance and transition to the regular dock without reading any text.
  await page.locator('.tl-pill').waitFor();
  await page.evaluate(()=>{
    const dock=document.createElement('div');
    dock.setAttribute('data-composer-dock','');
    document.body.append(dock);
    window.sessionRoot=document.querySelector('.tl-dock').parentElement;
    window.sessionRoot.remove();
  });
  await page.locator('.tl-dock--floating .tl-pill').waitFor();
  await open();
  await button('今天').waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(()=>document.body.append(window.sessionRoot));
  await page.locator('.tl-dock--floating').waitFor({state:'detached'});
  assert.equal(await page.locator('.tl-pill').count(),1);
  await page.evaluate(()=>document.querySelector('[data-composer-dock]').remove());
  await open();
  await selectDay('今天','20261215');
  assert.equal(await rows.count(),3);
  await label('联赛筛选').selectOption('Premier League');
  assert.equal(await rows.count(),2);
  await label('搜索球队或联赛').fill('曼城');
  assert.equal(await rows.count(),1);
  await menu.getByRole('button',{name:/收藏 曼城/}).click();
  await label('搜索球队或联赛').fill('');
  await selectDay('收藏','20261215');
  assert.equal(await rows.count(),1);
  await rows.first().click();
  await panel.getByText('MCI',{exact:true}).waitFor();
  await open();
  await selectDay('最近','20261215');
  assert.match(await rows.first().innerText(),/曼城/);
  await label('开球时区').selectOption('Asia/Shanghai');
  await selectDay('明天','20261216');
  assert.equal(await rows.count(),1);
  assert.match(await rows.first().innerText(),/巴塞罗那/);
  await rows.first().click();
  await panel.getByText('BAR',{exact:true}).waitFor();
  const rect=await panel.locator('.tl-head').boundingBox();
  await page.mouse.move(rect.x+25,rect.y+16);
  await page.mouse.down();
  await page.mouse.move(40,35,{steps:6});
  await page.mouse.up();
  await page.waitForFunction(()=>document.querySelector('.tl-window').style.left==='8px');
  await open();
  await selectDay('今天','20261215');
  assert.equal(await rows.count(),2);
  await menu.screenshot({path:'tmp/controls-chooser.png'});
  await menu.locator('summary').click();
  assert.equal(await menu.locator('input:checked').count(),0);
  await label('小窗视图').selectOption('极简');
  assert.equal(await panel.locator('.tl-tabs').count(),0);
  await label('小窗视图').selectOption('详细');
  await panel.locator('.tl-events').waitFor();
  await label('主题').selectOption('午夜蓝');
  await label('绘制帧率').selectOption('30');
  await label('透明度').selectOption('0.8');
  await menu.getByRole('checkbox',{name:/色弱/}).check();
  const local={...makeDemo(),title:'Synthetic local sample'};
  const upload=data=>label('导入本地回放').setInputFiles({name:'private-fixture.json',mimeType:'application/json',buffer:Buffer.from(data)});
  await upload(JSON.stringify(local));
  await panel.locator('.tl-replay-title').waitFor();
  assert.equal(await panel.getAttribute('data-theme'),'午夜蓝');
  assert.equal(await panel.evaluate(el=>el.style.opacity),'0.8');
  const pause=()=>page.getByTitle('播放 / 暂停').click();
  await pause();
  await label('回放片段').selectOption('6');
  await button('下一帧').click();assert.equal((await inspect()).seconds,6.1);
  assert.match(await panel.locator('.tl-meta').innerText(),/第 62 帧/);
  await button('上一帧').click();assert.equal((await inspect()).seconds,6);
  await button('+10s').click();await button('−5s').click();assert.equal((await inspect()).seconds,11);
  await button('−10s').click();await button('+5s').click();assert.equal((await inspect()).seconds,6);
  await label('球员轨迹').selectOption('5');
  await page.locator('textarea').fill('input');
  await page.keyboard.press('Space');await page.keyboard.press('ArrowRight');await page.keyboard.press('.');
  assert.equal(await page.locator('textarea').inputValue(),'input .');
  assert.equal((await inspect()).seconds,6);
  await panel.focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('.');
  assert.equal((await inspect()).seconds,11.1);
  await page.keyboard.press(',');await page.keyboard.press('ArrowLeft');
  assert.equal((await inspect()).seconds,6);
  await panel.screenshot({path:'tmp/controls-replay.png'});
  for(const speed of [.25,4]) {
    await label('播放速度').selectOption(String(speed));
    await panel.focus();await page.keyboard.press('Space');
    const a=await inspect(), start=Date.now();
    await page.waitForTimeout(700);
    const b=await inspect(), seconds=(Date.now()-start)/1000;
    assert.ok(Math.abs((b.seconds-a.seconds)/speed-seconds)<.2);
    assert.ok((b.draws-a.draws)/seconds<34);
    await pause();
  }
  await label('回放片段').selectOption('16');
  await open();await upload('invalid');
  await page.getByRole('alert').waitFor();
  assert.equal((await inspect()).seconds,16);
  await open();await button('播放合成演示 · 30 秒').click();
  await panel.getByText(/回放 · 合成演示/).waitFor();
  await open();await upload(JSON.stringify(local));
  await panel.getByText(/回放 · Synthetic/).waitFor();
  await pause();
  assert.ok(Math.abs((await inspect()).seconds-16)<1);
  const saved=await page.evaluate(()=>JSON.stringify(localStorage));
  assert.doesNotMatch(saved,/private-fixture|Synthetic local sample|frames|players/);
  assert.ok(requests.every(([method,host,p,q])=>method==='GET' && host==='controls.test' && !p.endsWith('/replay') && !q.includes('private-fixture')));
  assert.deepEqual(errors,[]);
  console.log('PASS: daily boards, timezone, league, aliases, favorite/recent, layouts, local replay, steps, keyboard isolation, 30 FPS, speed, resume, no upload');
} finally {await browser.close();}
