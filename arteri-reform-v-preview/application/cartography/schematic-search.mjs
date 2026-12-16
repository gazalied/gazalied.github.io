// A bounded shortest path over ordered source samples. Each state includes
// its incoming bearing, so the cost of the next choice includes its bend.
const TAU=2*Math.PI;
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const vector=(a,b)=>[b[0]-a[0],b[1]-a[1]];
const distance=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const angle=(a,b)=>Math.atan2(b[1]-a[1],b[0]-a[0]);
const bearingDelta=(a,b)=>Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
const directionCount={orthogonal:4,octilinear:8,multilinear:12,flexible:24};

function closest(p,a,b){
  const v=vector(a,b),u=vector(a,p),size=v[0]**2+v[1]**2;
  const t=size?Math.max(0,Math.min(1,(u[0]*v[0]+u[1]*v[1])/size)):0;
  return {error:Math.hypot(u[0]-v[0]*t,u[1]-v[1]*t),progress:t*Math.sqrt(size)};
}

function candidates(a,b,directions,step,flexible){
  const v=vector(a,b),bearing=(angle(a,b)+TAU)%TAU,lo=Math.floor(bearing/step);
  if(distance(a,b)<.0001)return [];
  if(flexible||bearingDelta(bearing,lo*step)<.075||bearingDelta(bearing,(lo+1)*step)<.075)return [[a,b]];
  const u=directions[lo%directions.length],w=directions[(lo+1)%directions.length],den=cross(u,w);
  const first=cross(v,w)/den,second=cross(u,v)/den;
  if(Math.min(first,second)<.16)return [[a,b]];
  return [[a,[a[0]+first*u[0],a[1]+first*u[1]],b],[a,[a[0]+second*w[0],a[1]+second*w[1]],b],[a,b]];
}

function evaluate(path,source,i,j,tolerance){
  const [a,b,c]=path,first=distance(a,b),total=first+(c?distance(b,c):0);
  let error=0,maxProgress=0,sourceLength=0;
  for(let k=i+1;k<=j;k++){
    sourceLength+=distance(source[k-1],source[k]);
    const p=source[k],p1=closest(p,a,b),p2=c?closest(p,b,c):null;
    const best=p2&&p2.error<p1.error?{error:p2.error,progress:first+p2.progress}:p1;
    if(best.error>tolerance||best.progress+Math.min(tolerance,.8)<maxProgress)return null;
    error+=best.error**2;
    maxProgress=Math.max(maxProgress,best.progress);
  }
  if(total>sourceLength*1.30+tolerance*.4||total<sourceLength*.52)return null;
  if(c){
    let near=Infinity;
    for(let k=i+1;k<=j;k++)near=Math.min(near,closest(b,source[k-1],source[k]).error);
    if(near>tolerance*1.15)return null;
  }
  return {departure:angle(a,b),arrival:c?angle(b,c):angle(a,b),error:error/(j-i),length:total};
}

export function optimizeSchematic(points,{angularSystem,bendPenalty,tolerance}){
  if(points.length<3||distance(points[0],points.at(-1))<tolerance*.5)return points;
  const count=directionCount[angularSystem],step=TAU/count;
  const dirs=Array.from({length:count},(_,i)=>[Math.cos(i*step),Math.sin(i*step)]);
  const states=points.map(()=>new Map());
  states[0].set(-1,{cost:0,arrival:null,prior:null,path:[points[0]]});
  for(let j=1;j<points.length;j++)for(let i=Math.max(0,j-28);i<j;i++){
    for(const path of candidates(points[i],points[j],dirs,step,angularSystem==='flexible')){
      const geometry=evaluate(path,points,i,j,tolerance);
      if(!geometry)continue;
      const {departure,arrival,error,length}=geometry;
      const bucket=Math.round((arrival+TAU)/step)%count;
      const deviation=bearingDelta(arrival,bucket*step);
      const base=(path.length-2)*bendPenalty+error/Math.max(.1,tolerance**2)+length*.014+
        (angularSystem==='flexible'?0:deviation/step*bendPenalty*.48);
      for(const prev of states[i].values()){
        const bend=prev.arrival===null?0:bearingDelta(prev.arrival,departure);
        const cost=prev.cost+base+(bend>.15?bendPenalty*(.55+bend/Math.PI):0)+.08;
        if(cost<(states[j].get(bucket)?.cost??Infinity))states[j].set(bucket,{cost,arrival,prior:prev,path:path.slice(1)});
      }
    }
  }
  let state=null;
  for(const choice of states.at(-1).values())if(!state||choice.cost<state.cost)state=choice;
  if(!state)return points;
  const path=[];
  for(let p=state;p;p=p.prior)path.push(p.path);
  return path.reverse().flat();
}
