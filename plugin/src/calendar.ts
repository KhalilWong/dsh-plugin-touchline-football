import type { MatchSummary, Team } from '../../src/types';

export const zones = { local: '本地', 'Asia/Shanghai': '北京', UTC: 'UTC' };
export type Zone = keyof typeof zones;
export type Day = '直播' | '昨天' | '今天' | '明天' | '收藏' | '最近';
const names = new Map(Object.entries({
  'manchester united':'曼联', 'manchester city':'曼城', arsenal:'阿森纳', chelsea:'切尔西',
  liverpool:'利物浦', 'tottenham hotspur':'热刺', 'newcastle united':'纽卡斯尔联',
  'real madrid':'皇家马德里 皇马', barcelona:'巴塞罗那 巴萨', 'atlético madrid':'马德里竞技 马竞',
  'atletico madrid':'马德里竞技 马竞', 'bayern munich':'拜仁慕尼黑', 'borussia dortmund':'多特蒙德',
  'paris saint-germain':'巴黎圣日耳曼 大巴黎', juventus:'尤文图斯', 'ac milan':'AC米兰',
  internazionale:'国际米兰 国米', 'inter milan':'国际米兰 国米', napoli:'那不勒斯',
  'inter miami cf':'迈阿密国际', 'shanghai port':'上海海港', 'shanghai shenhua':'上海申花',
  'beijing guoan':'北京国安', 'shandong taishan':'山东泰山', china:'中国 国足',
  'china pr':'中国 国足', japan:'日本', 'south korea':'韩国', england:'英格兰',
  argentina:'阿根廷', brazil:'巴西', france:'法国', germany:'德国', spain:'西班牙',
  portugal:'葡萄牙', italy:'意大利', netherlands:'荷兰', 'united states':'美国',
}));
function alias(team:Team) {
  return names.get(team.name?.toLowerCase()) || names.get(team.shortName?.toLowerCase()) || '';
}
export function teamName(team:Team) {
  return alias(team).split(' ')[0] || team.shortName || team.name || team.abbr;
}
export function matchesQuery(item:MatchSummary, query:string) {
  const text=[item.leagueName,...[item.home,item.away].flatMap(t=>[t.abbr,t.name,t.shortName,alias(t)])].join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(word=>text.includes(word));
}

const formats = new Map<Zone,Intl.DateTimeFormat>();
export function kickoff(date:string|number, zone:Zone) {
  const value=new Date(date);
  if (!Number.isFinite(value.getTime())) return {key:'',time:''};
  let fmt=formats.get(zone);
  if (!fmt) {
    fmt=new Intl.DateTimeFormat('en-GB',{timeZone:zone==='local'?undefined:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    formats.set(zone,fmt);
  }
  const parts=Object.fromEntries(fmt.formatToParts(value).map(p=>[p.type,p.value]));
  return {key:parts.year+parts.month+parts.day,time:parts.month+'/'+parts.day+' '+parts.hour+':'+parts.minute};
}

// Shift calendar dates independently of local daylight saving changes.
export function shiftDay(key:string, offset:number) {
  return new Date(Date.UTC(+key.slice(0,4),+key.slice(4,6)-1,+key.slice(6)+offset)).toISOString().slice(0,10).replaceAll('-','');
}
export function selectBoard(items:MatchSummary[],day:Day,today:string,zone:Zone,ids:string[]) {
  const rows=Array.from(new Map(items.map(m=>[m.id,m])).values());
  if(day==='直播') return rows.filter(m=>m.status.state==='in');
  if(day==='收藏'||day==='最近') {
    const yesterday=shiftDay(today,-1),tomorrow=shiftDay(today,1);
    return rows.filter(m=>{
      const date=kickoff(m.date,zone).key;
      return ids.includes(m.id) && (m.status.state==='in'||(date>=yesterday && date<=tomorrow));
    }).sort((a,b)=>ids.indexOf(a.id)-ids.indexOf(b.id));
  }
  const key=shiftDay(today,day==='昨天'?-1:day==='明天'?1:0);
  return rows.filter(m=>kickoff(m.date,zone).key===key).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
}
