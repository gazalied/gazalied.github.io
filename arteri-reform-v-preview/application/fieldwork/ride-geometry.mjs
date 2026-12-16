const RAD=Math.PI/180, DEG=111195;
const limit=(n,a,b)=>Math.max(a,Math.min(b,n));
const delta=(x,y)=>((x-y+540)%360)-180;
export const validXY=p=>Array.isArray(p)&&p.length===2&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180&&Math.abs(p[1])<=90;
export function ground(a,b){
  return Math.hypot(delta(a[0],b[0])*Math.cos((a[1]+b[1])*RAD/2),a[1]-b[1])*DEG;
}
export function bearing(a,b){
  const z=delta(b[0],a[0])*RAD,[p,q]=[a[1]*RAD,b[1]*RAD];
  return (Math.atan2(Math.sin(z)*Math.cos(q),Math.cos(p)*Math.sin(q)-Math.sin(p)*Math.cos(q)*Math.cos(z))/RAD+360)%360;
}
export const angleDiff=(a,b)=>delta(a,b);
export function legProjection(p,a,b){
  const cos=Math.cos(p[1]*RAD),x=delta(a[0],p[0])*cos,y=a[1]-p[1],dx=delta(b[0],a[0])*cos,dy=b[1]-a[1];
  const t=limit(-(x*dx+y*dy)/(dx*dx+dy*dy||1),0,1);
  return {t,d:Math.hypot(x+t*dx,y+t*dy)*DEG,xy:[((a[0]+t*delta(b[0],a[0])+540)%360)-180,a[1]+t*dy]};
}
export function pathMeasure(coords){
  const marks=[0];for(let i=1;i<coords.length;i++)marks.push(marks.at(-1)+ground(coords[i-1],coords[i]));
  return {coords,marks,total:marks.at(-1)};
}
export function pointAt(path,at){
  const {marks,coords,total}=path;
  if(at<=0)return coords[0];if(at>=total)return coords.at(-1);
  let lo=0,hi=coords.length-1;
  while(hi-lo>1){const mid=(hi+lo)>>1;if(marks[mid]>at)hi=mid;else lo=mid;}
  const a=coords[lo],b=coords[hi],f=(at-marks[lo])/(marks[hi]-marks[lo]||1);
  return [((a[0]+f*delta(b[0],a[0])+540)%360)-180,a[1]+f*(b[1]-a[1])];
}
export function closestAlong(path,xy,around=null){
  let best=null;
  for(let i=1;i<path.coords.length;i++){
    const {t,d,xy:point}=legProjection(xy,path.coords[i-1],path.coords[i]);
    const at=path.marks[i-1]+t*(path.marks[i]-path.marks[i-1]);
    const cost=d+(around==null?0:Math.min(650,Math.abs(at-around))*.23);
    if(!best||cost<best.cost)best={at,d,point,cost,index:i-1};
  }
  return best;
}

// Pair the ordered calls with the shape as a whole. At a loop or a
// retraced street, an independent nearest-point search picks the wrong pass.
export function locateCalls(path,stops,allowReverse=true){
  if(!stops.length||path.coords.length<2)return null;
  const hits=stops.map(s=>{
    const byMeter=new Map();
    for(let i=1;i<path.coords.length;i++){
      const {t,d}=legProjection(s.xy,path.coords[i-1],path.coords[i]);
      const at=path.marks[i-1]+t*(path.marks[i]-path.marks[i-1]),bucket=Math.round(at/23);
      if(!byMeter.has(bucket)||byMeter.get(bucket).d>d)byMeter.set(bucket,{at,d});
    }
    const all=[...byMeter.values()].sort((a,b)=>a.d-b.d);
    return all.slice(0,24);
  });
  function solve(dir){
    const rows=hits.map((row,i)=>row.map(h=>({d:h.d,at:dir===1?h.at:path.total-h.at,cost:Infinity,prev:null})));
    for(const h of rows[0])h.cost=h.d+Math.min(h.at,3000)*.035;
    for(let i=1;i<rows.length;i++){
      const chord=ground(stops[i-1].xy,stops[i].xy);
      for(const h of rows[i])for(const prev of rows[i-1]){
        const advance=h.at-prev.at;
        if(advance<-.5||advance<chord*.30-8)continue;
        const loss=prev.cost+h.d+Math.max(0,advance-Math.max(120,chord*2.4))*.08+Math.max(0,chord-advance)*.5;
        if(loss<h.cost){h.cost=loss;h.prev=prev;}
      }
    }
    let last=null,cost=Infinity;
    for(const a of rows.at(-1)){
      const score=a.cost+Math.min(path.total-a.at,3000)*.035;
      if(score<cost){last=a;cost=score;}
    }
    if(!last)return null;
    const calls=[];while(last){calls.push(last.at);last=last.prev;}
    return {dir,cost,along:calls.reverse()};
  }
  const forward=solve(1),reverse=allowReverse&&solve(-1);
  return !forward||reverse&&reverse.cost+8<forward.cost?reverse||null:forward;
}

// Index every physical shape once. The indexed line is separate from its
// serving patterns, since two routes can use exactly the same road.
export class RideMatcher{
  constructor(feed){
    this.stops=new Map(feed.stops.map(s=>[s.id,s]));this.routes=new Map(feed.routes.map(s=>[s.id,s]));
    this.patterns=new Map(feed.patterns.map(p=>[p.key,p]));this.last=null;this.states=new Map();
    this.rows=new Map();this.unusual=[];this.tracks=[];this.cache=new Map();this.cells=.004;
    const shapes=new Map();
    for(const p of feed.patterns)for(const key of p.shapeKeys||[]){
      let row=shapes.get(key);if(!row)shapes.set(key,row=[]);row.push(p);
    }
    for(const g of feed.geometry){
      const variants=g.key?shapes.get(g.key):[this.patterns.get(g.pattern)].filter(Boolean);
      if(!variants?.length)continue;
      const coords=g.coords.filter((p,i,a)=>validXY(p)&&(!i||ground(p,a[i-1])>.45));
      if(coords.length<2)continue;
      const path=pathMeasure(coords),track={path,g,variants,id:this.tracks.length};this.tracks.push(track);
      for(let i=1;i<coords.length;i++){
        const a=coords[i-1],b=coords[i],p=a.map(v=>Math.floor(v/this.cells)),q=b.map(v=>Math.floor(v/this.cells));
        const width=Math.max(Math.abs(q[0]-p[0]),Math.abs(q[1]-p[1]));
        const entry=[track,i,bearing(a,b)];
        if(width>35){this.unusual.push(entry);continue;}
        let keys=new Set();
        for(let j=0;j<=Math.max(1,width*2);j++){
          const t=j/Math.max(1,width*2),x=Math.floor((a[0]+(b[0]-a[0])*t)/this.cells),y=Math.floor((a[1]+(b[1]-a[1])*t)/this.cells);
          const k=x+':'+y;if(keys.has(k))continue;keys.add(k);
          let row=this.rows.get(k);if(!row)this.rows.set(k,row=[]);row.push(entry);
        }
      }
    }
  }
  calls(track,pattern){
    const key=track.id+'|'+pattern.key;
    if(this.cache.has(key))return this.cache.get(key);
    const stops=pattern.stops.map(id=>this.stops.get(id)).filter(Boolean);
    const alignment=locateCalls(track.path,stops),entry=alignment?{...alignment,stops}:null;
    this.cache.set(key,entry);return entry;
  }
  update(fix,lock=null){
    if(!validXY(fix?.xy))return {status:'waiting',candidates:[]};
    if(fix.accuracy>105)return {status:'inaccurate',candidates:[]};
    const last=this.last,t=last?(fix.ts-last.ts)/1000:0;
    if(last&&(!(t>0)||t>45)){this.states.clear();this.motion=null;this.evidence=0;}
    const distance=last&&t>0&&t<45?ground(last.xy,fix.xy):0,previous=this.motion;
    const heading=Number.isFinite(fix.heading)&&fix.speed>2?fix.heading:distance>Math.max(17,(fix.accuracy+(last?.accuracy||0))*.68)?bearing(last.xy,fix.xy):null;
    if(heading!=null){this.motion={angle:heading,ts:fix.ts};this.evidence=Math.min(500,(this.evidence||0)+distance);}
    this.last=fix;
    const moveAngle=this.motion&&fix.ts-this.motion.ts<14000?this.motion.angle:previous&&fix.ts-previous.ts<14000?previous.angle:null;
    const nearby=new Set(this.unusual),step=this.cells,[lon,lat]=fix.xy,cell=[Math.floor(lon/step),Math.floor(lat/step)];
    const radius=limit(fix.accuracy*1.5+36,60,190),dx=Math.min(18,Math.ceil(radius/(DEG*step*Math.max(.025,Math.cos(lat*RAD))))),dy=1;
    for(let j=-dy;j<=dy;j++)for(let i=-dx;i<=dx;i++)for(const e of this.rows.get((cell[0]+i)+':'+(cell[1]+j))||[])nearby.add(e);
    const perTrack=new Map();
    for(const [track,i,course] of nearby){
      if(lock?.route&&track.g.route!==lock.route)continue;
      const {path}=track,from=path.coords[i-1],to=path.coords[i],hit=legProjection(fix.xy,from,to);
      if(hit.d>radius)continue;
      const along=path.marks[i-1]+hit.t*(path.marks[i]-path.marks[i-1]);
      const raw={track,course,along,off:hit.d};
      const old=perTrack.get(track);
      if(!old)perTrack.set(track,[raw]);else old.push(raw);
    }
    const candidates=[],states=new Map();
    const eligible=[...perTrack].map(([track,list])=>[track,list.sort((a,b)=>a.off-b.off).slice(0,12)])
      .sort((a,b)=>a[1][0].off-b[1][0].off).slice(0,40);
    for(const [track,list] of eligible)for(const p of track.variants){
      if(lock?.pattern&&lock.pattern!==p.key)continue;
      const c=this.calls(track,p);if(!c||!c.stops.length)continue;
      const key=track.id+'|'+p.key,old=this.states.get(key);
      let best=null;
      for(const h of list){
        const at=c.dir===1?h.along:track.path.total-h.along,course=(h.course+(c.dir<0?180:0))%360;
        const pace=old&&t>0&&t<=45?at-old.at:null;
        const headingCost=moveAngle==null?0:Math.abs(angleDiff(course,moveAngle))/180*51;
        const continuity=pace==null?0:Math.max(0,-pace-18)*.9+Math.max(0,Math.abs(pace)-Math.max(distance*1.75,t*25)+-18)*.42;
        const end=c.along.at(-1),inService=at<c.along[0]-80||at>end+80?21:0;
        const cost=h.off+headingCost+continuity+inService+(track.g.source?0:21)+Math.min(32,c.cost/c.stops.length*.26);
        if(!best||cost<best.cost)best={at,cost,off:h.off};
      }
      if(!best)continue;
      // Small GPS fluctuations must not promote a stop from "passed" to
      // "next" again. Keep real loops distinct through the measured path.
      if(old&&best.at<old.at&&old.at-best.at<Math.max(34,fix.accuracy))best.at=old.at;
      const smooth=old?old.score*.45+best.cost*.55:best.cost;
      states.set(key,{at:best.at,score:smooth});
      const tolerance=limit(fix.accuracy*.65,16,35);
      const passed=c.along.findIndex(at=>at>=best.at-tolerance);
      const current=passed>=0&&ground(fix.xy,c.stops[passed].xy)<Math.max(24,tolerance)&&Math.abs(c.along[passed]-best.at)<tolerance*1.4?passed:-1;
      const next=passed<0?-1:current>=0?current+1:passed;
      candidates.push({route:p.route,pattern:p.key,head:p.head,stops:c.stops,
        current,next:next<c.stops.length?next:-1,passed:passed<0?c.stops.length:passed,
        remaining:next>=0&&next<c.along.length?Math.max(0,c.along[next]-best.at):null,score:smooth,off:best.off,estimated:!track.g.source});
    }
    this.states=states;
    candidates.sort((a,b)=>a.score-b.score);
    const routes=[],seen=new Set();for(const c of candidates)if(!seen.has(c.route)){seen.add(c.route);routes.push(c);}
    const a=candidates[0],runner=candidates.find(c=>c.route!==a?.route||c.pattern!==a?.pattern);
    const likely=a&&(lock?.pattern||(!runner||runner.score-a.score>Math.max(16,fix.accuracy*.47))&&
      (lock?.route||this.evidence>33)&&a.off<Math.max(42,fix.accuracy*1.3));
    return {status:!a?'no-match':likely?'matched':lock?.route?'direction':'ambiguous',match:likely?a:null,
      candidates:(lock?.route?candidates.filter((c,i,row)=>row.findIndex(k=>k.pattern===c.pattern)===i):routes).slice(0,4)};
  }
}
