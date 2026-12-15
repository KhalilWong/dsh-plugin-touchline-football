import type { MatchResponse, Play } from '../../src/types';
import { MatchEngine } from '../../src/lib/engine';
import { located, type KeyMoment } from './moments';

// Rebuild the approximate XI at the action instead of putting today's
// replacement onto the pitch before their substitution. Never retain the
// entire network response in a clip.
function clipLineups(match: MatchResponse, action: Play) {
  const lineups={...match.lineups};
  for (const side of ['home','away'] as const) {
    const lineup=match.lineups[side];
    const field=lineup.starters.slice();
    for (const e of match.timeline ?? []) {
      if (e.teamId!==match[side].id || (e.period && e.period>action.period) ||
          ((!e.period || e.period===action.period) && e.totalClock>action.totalClock)) continue;
      if(e.red && e.dismissedId) {
        const i=field.findIndex(p=>p.id===e.dismissedId);
        if(i>=0) field.splice(i,1);
      }
      if(!e.sub || !e.incomingId || !e.outgoingId || field.some(p=>p.id===e.incomingId)) continue;
      const i=field.findIndex(p=>p.id===e.outgoingId);
      if(i<0) continue;
      const incoming=lineup.onField?.find(p=>p.id===e.incomingId);
      field[i]={...field[i], id:e.incomingId, name:e.playerName, shortName:e.playerName,
        jersey:incoming?.jersey || e.jersey || '·'};
    }
    lineups[side]={...lineup,onField:field};
  }
  return lineups;
}

/** A single, bounded, event-driven preview. The live engine stays independent. */
export class MomentReview {
  readonly engine=new MatchEngine();
  readonly actions: Play[];
  readonly duration: number;
  elapsed=0;
  private cursor=0;
  private readonly clip: MatchResponse;

  constructor(match: MatchResponse, readonly row: KeyMoment) {
    const end=row.action;
    const recent=new Map<string, Play>();
    for(const p of match.plays) {
      if(!located(p) || p.period!==end.period || !Number.isFinite(p.totalClock) ||
         p.totalClock<end.totalClock-12 || p.totalClock>=end.totalClock || p.id===end.id) continue;
      recent.set(p.id,p);
      if(recent.size>63) recent.delete(recent.keys().next().value!);
    }
    this.actions=[...recent.values()].sort((a,b)=>a.totalClock-b.totalClock || a.order-b.order);
    this.actions.push(end);
    this.duration=end.totalClock-this.actions[0].totalClock+3;
    this.clip={...match,lineups:clipLineups(match,end),plays:[],timeline:[],commentary:[],stats:[],
      latestPlay:null,stale:false,playsError:null,
      status:{...match.status,period:end.period,state:'in',name:'STATUS_IN_PROGRESS',completed:false}};
    this.reveal();
  }

  private reveal() {
    const time=this.actions[0].totalClock+this.elapsed;
    const prior=this.cursor;
    while(this.cursor<this.actions.length && this.actions[this.cursor].totalClock<=time+1e-6) this.cursor++;
    if(prior===this.cursor) return;
    const latest=this.actions[this.cursor-1];
    this.engine.setMatch({...this.clip,plays:this.actions.slice(0,this.cursor),
      status:{...this.clip.status,clock:latest.totalClock,displayClock:latest.displayClock || this.row.clock}},true);
  }

  advance(seconds: number) {
    const stop=Math.min(this.duration,this.elapsed+seconds);
    while(this.elapsed<stop) {
      const next=Math.min(stop,this.elapsed+1/30);
      this.engine.tick(next-this.elapsed);
      this.elapsed=next;
      this.reveal();
    }
    return this.elapsed>=this.duration;
  }
}
