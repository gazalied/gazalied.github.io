import {geographicPoint,project} from '../maps/viewport.mjs';

const cache=new WeakMap();
const cell=36;
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const unit=(a,b)=>{
  const x=b[0]-a[0],y=b[1]-a[1],d=Math.hypot(x,y)||1;
  return [x/d,y/d];
};
const address=([x,y])=>[Math.floor(x/cell),Math.floor(y/cell)];
const add=(a,b,t)=>[a[0]+b[0]*t,a[1]+b[1]*t];

function sample(line,step){
  let count=0,next=0;
  const out=[],distances=[0];
  for(let i=1;i<line.length;i++){
    const a=line[i-1],b=line[i],d=distance(a,b),heading=unit(a,b);
    for(;next<count+d;next+=step)out.push({point:add(a,heading,next-count),along:next,heading});
    count+=d;
    distances.push(count);
  }
  return {line,out,distances};
}

function supported(track,index,other){
  // A geometric crossing or one pair of nearby samples supplies no bank
  // evidence. Confirm the same adjacent alignment before separating ink.
  const a=track.out[index-1]?.neighbors.get(other.route);
  const b=track.out[index+1]?.neighbors.get(other.route);
  const c=track.out[index+2]?.neighbors.get(other.route);
  const d=track.out[index-2]?.neighbors.get(other.route);
  const near=m=>m&&m.track===other.track&&Math.abs(m.order-other.order)<=3;
  return (near(a)&&near(b))||(near(b)&&near(c))||(near(d)&&near(a));
}

export function composeGeography(feed,limit){
  let variants=cache.get(feed);
  if(!variants)cache.set(feed,variants=new Map());
  if(variants.has(limit))return variants.get(limit);
  const usable=feed.geometry.filter(g=>g.source);
  const origin=usable[0]?.coords[0];
  if(!origin||!limit)return feed.geometry;
  const ref={origin,unit:1,offset:[0,0]},order=new Map(feed.routes.map((r,i)=>[r.id,i]));
  const modes=new Map(feed.routes.map(r=>[r.id,r.type]));
  const tracks=usable.map(g=>({...sample(g.coords.map(p=>project(...p,origin)),24),route:g.route,geometry:g}));
  const bins=new Map();
  for(const [track,row] of tracks.entries())for(const [i,s] of row.out.entries()){
    const key=address(s.point).join(':');
    if(!bins.has(key))bins.set(key,[]);
    bins.get(key).push({...s,track,route:row.route,order:i});
  }
  for(const [t,track] of tracks.entries())for(const s of track.out){
    const [x,y]=address(s.point),neighbors=new Map();
    const normal=[-s.heading[1],s.heading[0]];
    if(!s.heading.some(Boolean)){s.neighbors=neighbors;continue;}
    for(let i=x-1;i<=x+1;i++)for(let j=y-1;j<=y+1;j++)for(const q of bins.get(i+':'+j)??[]){
      if(q.track===t||q.route===track.route||modes.get(q.route)!==modes.get(track.route))continue;
      if(Math.abs(dot(s.heading,q.heading))<.963)continue;
      const delta=[q.point[0]-s.point[0],q.point[1]-s.point[1]],side=Math.abs(dot(delta,normal));
      const forward=Math.abs(dot(delta,s.heading));
      if(side>6||forward>19)continue;
      const score=side*side+forward*forward*.3;
      if(score<(neighbors.get(q.route)?.score??Infinity))neighbors.set(q.route,{...q,score});
    }
    s.neighbors=neighbors;
  }
  const composed=new Map();
  for(const track of tracks){
    for(const [i,s] of track.out.entries()){
      const routes=[track.route];
      for(const q of s.neighbors.values())if(supported(track,i,q))routes.push(q.route);
      routes.sort((a,b)=>order.get(a)-order.get(b));
      const [u,v]=s.heading,sign=(Math.abs(u)>=Math.abs(v)?u:v)<0?-1:1;
      const spacing=Math.min(3.4,2*limit/Math.max(1,routes.length-1));
      s.offset=(routes.indexOf(track.route)-(routes.length-1)/2)*spacing*sign;
    }
    if(!track.out.some(s=>s.offset))continue;
    const {line,distances,out,geometry}=track;
    let i=0;
    const coords=line.map((p,k)=>{
      if(k===0||k===line.length-1)return geometry.coords[k];
      const along=distances[k];
      while(i+1<out.length&&out[i+1].along<along)i++;
      const a=out[i],b=out[i+1]??a,step=b.along-a.along;
      const lead=unit(line[k-1],p),trail=unit(p,line[k+1]);
      // Keep tight source manoeuvres, platform approaches, and reversals.
      if(dot(lead,trail)<.80)return geometry.coords[k];
      const t=step?Math.min(1,(along-a.along)/step):0;
      const offset=a.offset*(1-t)+b.offset*t;
      const heading=unit(line[k-1],line[k+1]);
      return Math.abs(offset)>.06?geographicPoint(add(p,[-heading[1],heading[0]],offset),ref):geometry.coords[k];
    });
    composed.set(geometry,{...geometry,coords,displaced:true});
  }
  const result=feed.geometry.map(g=>composed.get(g)??g);
  if(variants.size===3)variants.delete(variants.keys().next().value);
  variants.set(limit,result);
  return result;
}
