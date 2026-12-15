const SLOTS = [
  [5, 50],
  [18, 18],
  [16, 38],
  [16, 62],
  [18, 82],
  [38, 16],
  [36, 38],
  [36, 62],
  [38, 84],
  [66, 34],
  [66, 66],
];

const round = (value) => Math.round(value * 100) / 100;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Original 30-second move. Both lines slide towards the same flank, with
// slower support runs than the passes. The keeper collects the final shot.
const move = [[0,50,50],[1,37,40],[4,40,36],[6,45,17],[10,62,15],
  [12,69,37],[14,73,43],[16,76,66],[18,82,63],[19,94,52],
  [21,94,48],[23,79,36],[25,71,36],[27,55,57],[30,42,63]];
function sample(t) {
  const i=move.findIndex(p=>p[0]>=t);
  if (i<0) return move.at(-1).slice(1);
  if (!i) return move[0].slice(1);
  const [at,x,y]=move[i-1], [end,u,v]=move[i];
  const a=(t-at)/(end-at);
  return [x+(u-x)*a,y+(v-y)*a];
}

export function makeDemo(seconds = 30, fps = 10) {
  const frames = [];
  const total = Math.round(seconds * fps);
  for (let f = 0; f < total; f += 1) {
    const t = f / total * 30;
    const [ballX,ballY]=sample(t);
    const [focusX,focusY]=sample(t-.5);
    const shift = (focusX - 50) * 0.30;

    const place = (slotIndex, side, wobblePhase) => {
      const [sx, sy] = SLOTS[slotIndex];
      const baseX = side === 'home' ? sx : 100 - sx;
      const drift = slotIndex===0?0:shift;
      const wobbleX = Math.sin(t * 0.5 + wobblePhase) * 1.4;
      const wobbleY = Math.cos(t * 0.43 + wobblePhase) * 1.8;
      let x=baseX+drift+wobbleX, y=sy+(focusY-50)*.12+wobbleY;
      const run=(start,end,from,to)=>{
        const w=clamp(Math.min(t-start,end-t)/3,0,1);
        const progress=clamp((t-start-3)/Math.max(1,end-start-6),0,1);
        x+=w*(from[0]+(to[0]-from[0])*progress-x);
        y+=w*(from[1]+(to[1]-from[1])*progress-y);
      };
      if(side==='home'){
        if(slotIndex===5) run(3,13,[45,18],[62,16]);
        if(slotIndex===9) run(9,17,[69,38],[73,44]);
        if(slotIndex===10) run(13,21,[76,67],[82,64]);
      } else {
        if(slotIndex===0) run(16,24,[95,52],[95,48]);
        if(slotIndex===2) run(20,28,[79,37],[71,37]);
        if(slotIndex===7) run(24,33,[55,58],[42,64]);
      }
      return [clamp(x,2,98),clamp(y,2,98)];
    };

    for (let i = 0; i < 11; i += 1) {
      const [x, y] = place(i, 'home', i * 0.7);
      frames.push(round(x), round(y));
    }
    for (let i = 0; i < 11; i += 1) {
      const [x, y] = place(i, 'away', i * 0.9 + 1.3);
      frames.push(round(x), round(y));
    }
    frames.push(round(ballX), round(ballY));
  }

  const players = [
    ...Array.from({ length: 11 }, (_, i) => ({
      id: `home-${i}`,
      name: `H${i + 1}`,
      jersey: String(i + 1),
      teamId: 'demo-home',
    })),
    ...Array.from({ length: 11 }, (_, i) => ({
      id: `away-${i}`,
      name: `A${i + 1}`,
      jersey: String(i + 1),
      teamId: 'demo-away',
    })),
  ];

  return {
    id: 'demo',
    title: `合成演示 · ${seconds} 秒`,
    source: 'synthetic',
    fps: fps,
    duration: seconds,
    chapters: [[6,'边路推进'],[12,'中路接应'],[16,'转移到另一侧'],[18,'射门与扑救'],[23,'反击']]
      .map(([at,label])=>({seconds:at*seconds/30,label})),
    teams: [
      { id: 'demo-home', name: 'Demo Home', abbr: 'HOM', color: '#3b7dd8' },
      { id: 'demo-away', name: 'Demo Away', abbr: 'AWY', color: '#d8733b' },
    ],
    players,
    hasBall: true,
    frames,
  };
}
