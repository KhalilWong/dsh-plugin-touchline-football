import type { MatchResponse, Play, TimelineEvent } from '../../src/types';

export const labels = {
  goal: '进球', own: '乌龙球', penalty: '点球命中', miss: '点球未进',
  scored: '点球大战 · 命中', failed: '点球大战 · 未进', shootout: '点球大战',
  yellow: '黄牌', red: '红牌', sub: '换人', break: '阶段结束',
  shot: '射门', onTarget: '射正', offTarget: '射偏', save: '扑救', block: '封堵',
  blocked: '射门被封堵', review: 'VAR', confirmed: 'VAR · 确认', overturned: 'VAR · 改判',
  correction: '比分更正', cancelled: '进球无效',
};
export type KeyKind = keyof typeof labels;
export interface KeyMoment {
  key: string;
  kind: KeyKind;
  clock: string;
  teamId: string | null;
  player: string;
  score: { home: number; away: number } | null;
  action: Play;
}

export function located(p: Pick<Play,'x'|'y'>) {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function momentKind(event: TimelineEvent): KeyKind | null {
  const type = (event.type || event.typeText || '').toLowerCase().replace(/[\s_-]+/g,'-');
  if (type==='deleted-after-review') return null;
  if (/^var(?:-|$)|^video-review/.test(type)) {
    if (/cancel|overturn|revers/.test(type)) return 'overturned';
    return /confirm|upheld/.test(type) ? 'confirmed' : 'review';
  }
  if (/^score-(correction|corrected)$/.test(type)) return 'correction';
  if (/^goal-(disallowed|cancelled)$/.test(type)) return 'cancelled';
  if (event.shootout || /^(?:penalty-)?shootout/.test(type)) {
    if (event.goal) return 'scored';
    return /miss|saved|blocked|off-target|failed/.test(type) ? 'failed' : 'shootout';
  }
  if (event.goal) return event.ownGoal || type==='own-goal' ? 'own' : event.penalty ? 'penalty' : 'goal';
  if (event.penalty && (event.shot || /^penalty-(missed|saved|blocked|off-target)$/.test(type))) return 'miss';
  if (event.red || type==='red-card') return 'red';
  if (event.yellow || type==='yellow-card') return 'yellow';
  if (event.sub || type==='substitution') return 'sub';
  if (/^(half-?time|full-?time|end-match|end-regular-time)$/.test(type)) return 'break';
  if (type==='blocked-shot' || type==='shot-blocked') return 'blocked';
  if (type==='block' || type==='shot-block') return 'block';
  if (/^save(?:-|$)/.test(type) || event.save) return 'save';
  if (type==='shot-on-target') return 'onTarget';
  if (type==='shot-off-target') return 'offTarget';
  if (type==='shot' || (event.shot && !/^(assists-shot|goal-kick|deleted-after-review)$/.test(type))) return 'shot';
  return null;
}

const goals = new Set<KeyKind>(['goal','own','penalty']);
const attempts = new Set<KeyKind>(['shot','blocked','onTarget','offTarget','goal','miss','penalty']);

// ESPN also tags outfield blocks as "save". Keep the provider's team
// statistics untouched and only refine the label for a known outfield player.
function knownOutfielder(match: MatchResponse, action: Play) {
  if(match.source?.provider!=='ESPN') return false;
  const side=action.teamId===match.home.id ? 'home' : action.teamId===match.away.id ? 'away' : null;
  const lineup=side && match.lineups?.[side];
  if(!lineup || lineup.synthetic) return false;
  const candidates=new Map([...lineup.starters,...(lineup.onField??[])].map(p=>[p.id,p]));
  const people=[...candidates.values()].filter(p=>action.playerId ? p.id===action.playerId :
    !!action.playerName && p.name===action.playerName);
  return people.length===1 && !!people[0].positionAbbr && !/^(g|gk|goalkeeper)$/i.test(people[0].positionAbbr);
}

export function keyMoments(match: MatchResponse | null): KeyMoment[] {
  if (!match) return [];
  const plays = new Map(match.plays.filter(p=>p.id).map(p=>[p.id,p]));
  const seen = new Set<string>();
  const rows: KeyMoment[] = [];
  const sourceGoals = {home:0,away:0};
  // Prefer the summary's identities, enrich from the detailed feed by ID.
  // A fallback key also catches separate details for the same goal.
  const timeline=match.timeline??[];
  for (const [index,e] of [...timeline, ...plays.values()].entries()) {
    const kind = momentKind(e);
    if (!kind || (e.id && seen.has('id:'+e.id))) continue;
    const p = plays.get(e.id);
    if (p?.type==='deleted-after-review') continue;
    const period = e.period || p?.period || match.status?.period || 1;
    const teamId = e.teamId ?? p?.teamId ?? null;
    const player = e.playerName || p?.playerName || '';
    const who = ('incomingId' in e && e.incomingId) || player || e.id;
    const group = goals.has(kind) ? 'goal' : kind;
    const time = e.totalClock ?? p?.totalClock;
    const fingerprint = [group, time ?? e.displayClock, teamId, who, e.shootout ? e.id : ''].join('|');
    const key = e.id ? 'id:'+e.id : fingerprint;
    if (seen.has(fingerprint)) { seen.add(key); continue; }
    seen.add(key);
    seen.add(fingerprint);
    if (goals.has(kind) && match.splitPlays && teamId) {
      // The score channel may have removed a goal while positions still
      // carry the previous revision. Do not resurrect it from the old feed.
      const side=teamId===match.home.id?'home':'away';
      if (index>=timeline.length && sourceGoals[side]>=match[side].score) continue;
      sourceGoals[side]++;
    }
    const location = p && located(p) ? p : e;
    const action: Play = { ...e, order:p?.order ?? 0, period, totalClock:time,
      teamId, playerName:player, playerId:p?.playerId, jersey:p?.jersey || e.jersey,
      x:location.x, y:location.y, x2:location.x2, y2:location.y2,
      homeScore:p?.homeScore, awayScore:p?.awayScore };
    rows.push({ key, kind:kind==='save' && knownOutfielder(match,action) ? 'block' : kind,
      action, clock:e.displayClock || p?.displayClock || '—', teamId,
      player:kind==='break' ? e.typeText || labels.break :
        kind==='sub' && 'outgoingName' in e && e.outgoingName ? player+' ↑ · '+e.outgoingName+' ↓' :
        player || e.shortText || e.text || '', score:null });
  }
  rows.sort((a,b)=>a.action.period-b.action.period || a.action.totalClock-b.action.totalClock ||
    a.action.order-b.action.order);
  let home=0, away=0;
  for (const row of rows) {
    if (!goals.has(row.kind)) continue;
    const {homeScore,awayScore}=row.action;
    if (typeof homeScore==='number' && Number.isFinite(homeScore) &&
        typeof awayScore==='number' && Number.isFinite(awayScore)) {
      home=homeScore; away=awayScore;
    } else {
      if (row.teamId!==match.home.id && row.teamId!==match.away.id) continue;
      const reverse=row.kind==='own' && match.source?.provider!=='ESPN';
      if ((row.teamId===match.home.id)!==reverse) home++; else away++;
    }
    row.score={home,away};
  }
  return rows;
}

export function analysisFor(match: MatchResponse) {
  const shots = keyMoments(match).filter(r=>attempts.has(r.kind) && located(r.action) &&
    (r.teamId===match.home.id || r.teamId===match.away.id));
  const period=match.status.period;
  const actions=new Map(match.plays.filter(p=>p.period===period && Number.isFinite(p.totalClock)).map(p=>[p.id,p]));
  const end=Array.from(actions.values()).reduce((clock,p)=>Math.max(clock,p.totalClock),match.status.clock || 0);
  const trend=Array.from({length:3},()=>({ home:0,away:0,observed:false }));
  for (const p of actions.values()) {
    const slot=trend[2-Math.floor((end-p.totalClock)/300)];
    if (!slot || !located(p) || p.shootout || (p.teamId!==match.home.id && p.teamId!==match.away.id)) continue;
    slot.observed=true;
    if (!/^(pass|cross|take-on|ball-touch|shot(?:-|$)|goal$|goal---header)/.test(p.type)) continue;
    if (p.teamId===match.home.id && p.x!>=200/3) slot.home++;
    if (p.teamId===match.away.id && p.x!<=100/3) slot.away++;
  }
  return {shots,trend};
}
