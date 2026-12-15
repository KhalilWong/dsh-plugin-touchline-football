import {useEffect, useMemo, useState} from 'react';
import type {MatchSummary} from '../../src/types';
import {kickoff,matchesQuery,selectBoard,shiftDay,teamName,zones,type Day,type Zone} from './calendar';

export const reminders=['开赛','进球','红牌','终场'] as const;
export type Reminder=typeof reminders[number];
export interface Preferences {
  zone:Zone;
  favorites:string[];
  recent:string[];
  alerts:Reminder[];
  fps:30|60;
  opacity:number;
  contrast:boolean;
  theme:'草绿'|'午夜蓝';
  layout:'极简'|'标准'|'详细';
}
export function preferences(raw?:Partial<Preferences>|null):Preferences {
  const ids=(values?:string[])=>Array.isArray(values)?values.filter(v=>typeof v==='string').slice(0,50):[];
  return {
    zone:raw?.zone==='Asia/Shanghai'||raw?.zone==='UTC'?raw.zone:'local',
    favorites:ids(raw?.favorites), recent:ids(raw?.recent),
    alerts:reminders.filter(a=>Array.isArray(raw?.alerts)&&raw.alerts.includes(a)),
    fps:raw?.fps===30?30:60, opacity:[.65,.8,1].includes(raw?.opacity??0)?raw!.opacity!:1,
    contrast:raw?.contrast===true,theme:raw?.theme==='午夜蓝'?'午夜蓝':'草绿',
    layout:raw?.layout==='极简'||raw?.layout==='详细'?raw.layout:'标准',
  };
}

interface Props {
  live:MatchSummary[];
  delay:number;
  active:string|null;
  prefs:Preferences;
  change:(patch:Partial<Preferences>)=>void;
  pick:(item:MatchSummary)=>void;
  load:(date:string,signal:AbortSignal)=>Promise<{matches:MatchSummary[];stale?:boolean}>;
}
const days:Day[]=['直播','昨天','今天','明天','收藏','最近'];
export function Chooser({live,delay,active,prefs,change,pick,load}:Props) {
  const [day,setDay]=useState<Day>('直播');
  const [query,setQuery]=useState('');
  const [league,setLeague]=useState('');
  const [board,setBoard]=useState<MatchSummary[]>([]);
  const [notice,setNotice]=useState('');
  const [refresh,setRefresh]=useState(0);
  const {zone,favorites,recent}=prefs;
  const today=kickoff(Date.now(),zone).key;
  const archive=day==='收藏'||day==='最近';
  const key=day==='直播'?'':shiftDay(today,day==='昨天'?-1:day==='明天'?1:0);
  useEffect(()=>{
    if(!key) return;
    const controller=new AbortController();
    const signal=controller.signal;
    setBoard([]);
    setNotice('读取赛程中…');
    const offsets=archive?[-2,-1,0,1,2]:[-1,0,1];
    const received=new Map<number,MatchSummary[]>();
    let incomplete=false;
    // Render available days immediately, even if an adjacent board times out.
    void Promise.all(offsets.map(async offset=>{
      try {
        const data=await load(shiftDay(key,offset),signal);
        if(signal.aborted) return;
        if(data.stale) incomplete=true;
        received.set(offset,data.matches);
        setBoard([...received.values()].flat());
      } catch { incomplete=true; }
    })).then(()=>{
      if(!signal.aborted) setNotice(incomplete?'部分赛程未更新，点此重试':'');
    });
    const timer=window.setInterval(()=>setRefresh(n=>n+1),60000);
    return ()=>{controller.abort();window.clearInterval(timer);};
  },[key,archive,load,refresh]);
  const rows=useMemo(()=>selectBoard(day==='直播'?live:[...board,...live],day,today,zone,day==='收藏'?favorites:recent),
    [day,live,board,today,zone,favorites,recent]);
  const leagues=Array.from(new Set(rows.map(m=>m.leagueName).filter(Boolean)));
  const visible=rows.filter(m=>(!league||m.leagueName===league)&&matchesQuery(m,query));
  return <>
    <details className="tl-config">
      <summary>显示与提醒 · {prefs.layout} · {prefs.fps} FPS</summary>
      <div className="tl-options">
        <select aria-label="小窗视图" value={prefs.layout} onChange={e=>change({layout:e.target.value as Preferences['layout']})}>
          {['极简','标准','详细'].map(v=><option key={v}>{v}</option>)}
        </select>
        <select aria-label="主题" value={prefs.theme} onChange={e=>change({theme:e.target.value as Preferences['theme']})}>
          <option>草绿</option><option>午夜蓝</option>
        </select>
        <select aria-label="透明度" value={prefs.opacity} onChange={e=>change({opacity:Number(e.target.value)})}>
          {[1,.8,.65].map(v=><option key={v} value={v}>{v*100}%</option>)}
        </select>
        <select aria-label="绘制帧率" value={prefs.fps} onChange={e=>change({fps:e.target.value==='30'?30:60})}>
          <option value={30}>30 FPS</option><option value={60}>60 FPS</option>
        </select>
        <label><input type="checkbox" checked={prefs.contrast} onChange={e=>change({contrast:e.target.checked})}/>色弱配色 · 主黄客蓝</label>
      </div>
      <div className="tl-options">当前场次提醒
        {reminders.map(v=><label key={v}><input type="checkbox" checked={prefs.alerts.includes(v)}
          onChange={e=>change({alerts:e.target.checked?[...prefs.alerts,v]:prefs.alerts.filter(a=>a!==v)})}/>{v}</label>)}
      </div>
      聚焦回放球场后，空格暂停，← → 跳 5 秒，逗号和句号逐帧。
    </details>
    <div className="tl-days">
      {days.map(d=><button type="button" key={d} aria-pressed={d===day} onClick={()=>{setDay(d);setLeague('');}}>{d}</button>)}
    </div>
    <div className="tl-filters">
      <input type="search" aria-label="搜索球队或联赛" placeholder="球队或联赛" value={query} onChange={e=>setQuery(e.target.value)}/>
      <select aria-label="联赛筛选" value={league} onChange={e=>setLeague(e.target.value)}>
        <option value="">全部联赛</option>{leagues.map(l=><option key={l}>{l}</option>)}
      </select>
      <select aria-label="开球时区" value={zone} onChange={e=>change({zone:e.target.value as Zone})}>
        {Object.entries(zones).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select>
    </div>
    {archive && <div className="tl-menu__head">显示昨今明赛程和直播中的场次</div>}
    {!!key && notice && <button type="button" className="tl-item" onClick={()=>setRefresh(n=>n+1)}>{notice}</button>}
    {!visible.length && (!key||!notice) && <div className="tl-menu__head">暂无匹配场次</div>}
    <div className="tl-games">
      {visible.map(item=>{
        const stored=favorites.includes(item.id), pre=item.status.state==='pre';
        const date=kickoff(item.date,zone);
        const score=delay||pre?'VS':item.home.score+' – '+item.away.score;
        return <div className="tl-game" key={item.id}>
          <button type="button" role="menuitemradio" aria-checked={item.id===active}
            className={'tl-item'+(item.id===active?' is-active':'')} onClick={()=>pick(item)}>
            <span className="tl-item__league">{item.leagueName} · {date.time}</span>
            <span className="tl-item__row">
              <span className="tl-item__team">{teamName(item.home)}</span><b>{score}</b>
              <span className="tl-item__team tl-item__team--away">{teamName(item.away)}</span>
            </span>
            <span className="tl-item__clock">{delay?'延时 '+delay+' 秒':pre?'未开赛':item.status.state==='post'?'终场':item.status.displayClock}</span>
          </button>
          <button type="button" className="tl-star" aria-pressed={stored} aria-label={'收藏 '+teamName(item.home)+' 对 '+teamName(item.away)}
            onClick={()=>change({favorites:stored?favorites.filter(id=>id!==item.id):[item.id,...favorites].slice(0,50)})}>{stored?'★':'☆'}</button>
        </div>;
      })}
    </div>
  </>;
}
