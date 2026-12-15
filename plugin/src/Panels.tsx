import { useMemo } from 'react';
import type { MatchResponse } from '../../src/types';
import { analysisFor, labels } from './moments';

const stats = [
  ['possessionPct','控球率'], ['totalShots','射门'], ['shotsOnTarget','射正'],
  ['wonCorners','角球'], ['saves','扑救'], ['expectedGoals','预期进球 xG'],
];

function Comparison({label, home, away, left, right}: {
  label:string; home:number|null; away:number|null; left?:string; right?:string;
}) {
  const known=home!=null && away!=null;
  const total=known ? home+away : 0;
  return <div className="tl-compare">
    <b>{home==null ? '—' : left || home}</b>
    <i><span style={{width:total ? 100*home!/total+'%' : 0}} /></i>
    <span>{label}</span>
    <i><span style={{width:total ? 100*away!/total+'%' : 0}} /></i>
    <b>{away==null ? '—' : right || away}</b>
  </div>;
}

export function Stats({match}: {match: MatchResponse}) {
  const {shots,trend}=useMemo(()=>analysisFor(match),[match]);
  const provider=match.source?.provider;
  return <div className="tl-panel tl-stats">
    <div className="tl-stat-head"><b>{match.home.abbr}</b><span>比赛统计 · {provider || '数据源未标明'}</span><b>{match.away.abbr}</b></div>
    {stats.map(([key,label])=>{
      const stat=match.stats?.find(s=>s.key===key);
      if(key==='expectedGoals' && (!provider || !stat || (stat.home==null && stat.away==null))) return null;
      return <Comparison key={key} label={label} home={stat?.home??null} away={stat?.away??null}
        left={stat?.homeDisplay} right={stat?.awayDisplay}/>;
    })}
    <div className="tl-graphs">
      <div>
        <h4>射门分布 · {shots.length} 次有坐标</h4>
        {shots.length ? <div className="tl-shotmap" role="img" aria-label="有坐标的射门起点，实心为进球">
          <i/><i/>
          {shots.map(({key,clock,action:p,player,kind})=><span key={key}
            className={(p.teamId===match.home.id?'tl-home':'tl-away')+(p.goal?' is-goal':'')}
            style={{left:Math.min(99,Math.max(1,p.x!))+'%',top:Math.min(99,Math.max(1,p.y!))+'%'}}
            title={[clock,labels[kind],player].join(' ')}/>)}
        </div> : <small>暂无射门位置</small>}
        {!!shots.length && <small>实心为进球 · 不含点球大战</small>}
      </div>
      <div>
        <h4>近期进攻 · 本节</h4>
        {trend.map((bin,i)=><Comparison key={i} label={['10–15 分','5–10 分','近 5 分'][i]}
          home={bin.observed?bin.home:null} away={bin.observed?bin.away:null}/>)}
        <small>进攻三区内的传球、触球、突破及射门次数</small>
      </div>
    </div>
  </div>;
}

export function Lineups({match}: {match:MatchResponse}) {
  return <div className="tl-panel tl-lineups">{(['home','away'] as const).map(side=>{
    const lineup=match.lineups[side], players=lineup.onField ?? lineup.starters;
    return <div key={side}>
      <h4>{match[side].abbr} · {lineup.synthetic?'示意阵容':lineup.lineupPending?'名单待确认':
        lineup.dismissedCount ? players.length+' 人在场' : lineup.formation || '在场阵容'}</h4>
      {players.map((p,i)=><div className="tl-member" key={p.id || i}>
        <b>{p.jersey || '–'}</b>
        <span title={p.name}>{p.name}</span>
        {p.subbedIn && <em title="替补上场">↑</em>}
        <small title={p.position}>{p.positionAbbr || '–'}</small>
      </div>)}
      {!players.length && <small>暂无阵容</small>}
    </div>;
  })}</div>;
}
