import type { EnginePlayer, Play, Vec } from '../types';

// The drawing uses percentages. Distances, steering and collision checks use
// a fixed reference pitch in metres, independent of the canvas aspect ratio.
const X = 1.05, Y = 0.68;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
export const metres = (a: Vec, b: Vec) => Math.hypot((a.x-b.x)*X, (a.y-b.y)*Y);
const keeper = (p: EnginePlayer) => /^(g|gk|goalkeeper)$/i.test(p.role);

export function phaseOf(event: Play, previous?: Play) {
  if (event.corner || /corner|free[ -]?kick|throw[ -]?in|goal[ -]?kick|penalty/.test(event.type)) return 'restart';
  if (event.shot || (event.x != null && Math.abs(event.x-50)>=32 && Math.abs((event.y??50)-50)<30)) return 'box';
  if (previous?.teamId && event.teamId && previous.teamId!==event.teamId &&
      previous.period===event.period && event.totalClock-previous.totalClock<=6) return 'transition';
  if (Math.abs((event.y??50)-50)>30) return 'wing';
  return 'open';
}

function limitTarget(p: EnginePlayer) {
  const {target,base}=p;
  target.x=clamp(target.x,3,97);
  target.y=clamp(target.y,4,96);
  const dx=target.x-base.x, dy=target.y-base.y;
  const scale=Math.max(1,Math.hypot(dx,dy)/18,metres(base,target)/18);
  target.x=base.x+dx/scale;
  target.y=base.y+dy/scale;
}

// Resolve preferred lanes before moving, never teleport a player out of a clash.
function separate(players: EnginePlayer[]) {
  for (let i=0;i<players.length;i++) {
    const a=players[i];
    for(let j=0;j<i;j++) {
      const b=players[j];
      let dx=(a.target.x-b.target.x)*X, dy=(a.target.y-b.target.y)*Y;
      if(Math.abs(dx)>6 || Math.abs(dy)>6) continue;
      const minimum=a.side===b.side?6:5.5;
      const distance=Math.hypot(dx,dy);
      if(distance>=minimum) continue;
      if (!distance) { dx=0; dy=1; }
      const push=(minimum-distance)/(distance||1);
      const share=keeper(a)||a.active ? 0 : keeper(b)||b.active ? 1 : 0.5;
      a.target.x+=dx*push*share/X;
      a.target.y+=dy*push*share/Y;
      b.target.x-=dx*push*(1-share)/X;
      b.target.y-=dy*push*(1-share)/Y;
    }
  }
}

export function setLiveTargets(players: EnginePlayer[], ball: Vec, event: Play | null,
                               previous: Play | undefined, actor: EnginePlayer | null, kickoff: boolean) {
  const phase=event && phaseOf(event,previous);
  const home=players.filter(p=>p.side==='home').length;
  for(const p of players) {
    p.active=p===actor;
    p.hasBall=p.active && metres(p.pos,ball)<2.5;
    const forward=p.side==='home'?1:-1;
    const depth=50+(p.base.x-50)*forward;
    const progress=50+(ball.x-50)*forward;
    const attacking=p.teamId===event?.teamId;
    const short=(forward===1?home:players.length-home)<11;
    let x=depth, y=p.base.y;
    if(kickoff) {
      x=keeper(p)?depth:4+depth*0.45;
    } else if(event && keeper(p)) {
      // The keeper moves up behind possession and covers the near post on defence.
      x=clamp(2.4+progress*0.12+(attacking?1:0),2.8,15);
      y=50+clamp((ball.y-50)*(progress<25?0.28:0.14),-8,8);
    } else if(event) {
      const buildup=attacking && progress<35 && phase==='open';
      const width=short?0.72:attacking?(buildup?1.08:1):0.78;
      const line=(depth-45.5)/26.5;
      const push=phase==='transition'?3:phase==='box'?6:4;
      const centre=50+(progress-50)*0.62+(attacking?push:-push)-(short?3:0);
      x=centre+line*(attacking?16:13);
      y=50+(p.base.y-50)*width+(ball.y-50)*(phase==='wing'?0.39:0.27);
      if (buildup && line<0) x-=3;
      if (phase==='wing' && line>0 && Math.abs(p.base.y-ball.y)<25) x+=4;
      if (phase==='box' || (phase==='restart' && Math.abs(progress-50)>25)) {
        y=50+(y-50)*0.76;
        x+=attacking && progress>75?4:!attacking && progress<25?-3:0;
      }
      if(p===actor) {
        x+=((50+((event.x??ball.x)-50)*forward)-x)*0.8;
        y+=((event.y??ball.y)-y)*0.8;
      }
    }
    p.target={x:50+(x-50)*forward,y};
    if (!kickoff) limitTarget(p);
  }
  if(!kickoff && event) {
    separate(players);
    for(const p of players) limitTarget(p);
  }
}

// Project relative velocities onto the line between the players. If they
// would close the available gap too fast, brake and pass on opposite sides.
function avoid(players: EnginePlayer[], desired: Vec[]) {
  for (let i=0;i<players.length;i++) {
    const a=players[i], u=desired[i];
    for (let j=0;j<i;j++) {
      const b=players[j], v=desired[j];
      const x=(b.pos.x-a.pos.x)*X, y=(b.pos.y-a.pos.y)*Y;
      if(Math.abs(x)>11 || Math.abs(y)>11) continue;
      const d=Math.hypot(x,y);
      if(d<0.001 || d>11) continue;
      const nx=x/d, ny=y/d;
      const closing=(u.x-v.x)*nx+(u.y-v.y)*ny;
      const across=(u.y-v.y)*nx-(u.x-v.x)*ny;
      const gap=Math.max(0,d-5);
      const brake=closing-Math.min(gap*1.5,Math.sqrt(gap*8));
      if(brake<=0 || Math.abs(across)*gap>closing*3.5) continue;
      const steer=Math.sign(across||1)*Math.max(0,Math.min(brake,2)-Math.abs(across)*0.4);
      const dx=(brake*nx+steer*ny)*0.5, dy=(brake*ny-steer*nx)*0.5;
      u.x-=dx; u.y-=dy;
      v.x+=dx; v.y+=dy;
    }
  }
}

export function moveLivePlayers(players: EnginePlayer[], dt: number, snap: boolean, settle: boolean) {
  if (snap) {
    for(const p of players) { p.pos={...p.target}; p.velocity=undefined; }
    return;
  }
  if(dt<=0) return;
  const desired=players.map(p=>{
    const dx=(p.target.x-p.pos.x)*X, dy=(p.target.y-p.pos.y)*Y;
    const rate=settle ? 0 : Math.min(1.85,(keeper(p)?3.8:5)/(Math.hypot(dx,dy)||1));
    return {x:dx*rate,y:dy*rate};
  });
  if (!settle) avoid(players,desired);
  for(const [index,p] of players.entries()) {
    const v=p.velocity ??= {x:0,y:0};
    const {x,y}=desired[index];
    if (metres(p.pos,p.target)<0.001 && Math.hypot(v.x,v.y)<0.01 && Math.hypot(x,y)<0.01) {
      p.pos={...p.target};
      v.x=v.y=0;
      continue;
    }
    // Brake before a turn. Limiting the change of the entire velocity vector
    // bounds lateral acceleration as well as changes of speed.
    const rate=Math.max(1,Math.hypot(x,y)/(keeper(p)?3.8:5),Math.hypot(x/X,y/Y)/6);
    const ax=x/rate-v.x, ay=y/rate-v.y;
    const gain=Math.min(1,dt*5.2/(Math.hypot(ax,ay)||1));
    v.x+=gain*ax;
    v.y+=gain*ay;
    p.pos.x+=v.x*dt/X;
    p.pos.y+=v.y*dt/Y;
  }
}
