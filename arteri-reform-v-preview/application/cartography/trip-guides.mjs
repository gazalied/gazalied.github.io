import {matchCalls} from './schematic-layout.mjs';

const length=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const samples=(points,limit)=>points.length<=limit?points:
  Array.from({length:limit},(_,i)=>points[Math.round(i*(points.length-1)/(limit-1))]);
function distanceTo(p,points){
  let best=Infinity;
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],x=b[0]-a[0],y=b[1]-a[1];
    const t=Math.min(1,Math.max(0,((p[0]-a[0])*x+(p[1]-a[1])*y)/(x*x+y*y||1)));
    best=Math.min(best,Math.hypot(p[0]-a[0]-x*t,p[1]-a[1]-y*t));
  }
  return best;
}
const pair=(a,b)=>a<b?a+':'+b:b+':'+a;
const separateFrom=(guide,points)=>guide.points.reduce((n,p)=>n+distanceTo(p,points),0)/guide.points.length;

// A whole-route shape cannot distinguish nearby streets used on separate
// passes. Keep a guide between consecutive stops, based on their ordered
// positions on the source shape. Skip large turnbacks with no extra calls.
export function tripGuides(patterns,geometry,places){
  const shapes=new Map(geometry.filter(g=>g.source&&g.key).map(g=>[g.key,g]));
  const raw=new Map(places.flatMap(s=>s.stopIds.map(id=>[id,s.raw])));
  const idFor=new Map(places.flatMap(s=>s.stopIds.map(id=>[id,s.id])));
  const maps=new Map(),chosen=new Map();
  for(const p of patterns){
    const shape=(p.shapeKeys||[]).map(k=>shapes.get(k)).filter(Boolean).sort((a,b)=>a.i-b.i)[0];
    if(!shape||p.stops.length<2)continue;
    const ids=p.stops.filter(id=>raw.has(id));
    if(ids.length!==p.stops.length)continue;
    const calls=matchCalls(shape.points,ids,raw),ref=[];
    let byPair=maps.get(p.route);if(!byPair)maps.set(p.route,byPair=new Map());
    const from=shape.points;
    for(let i=1;i<ids.length;i++){
      const a=raw.get(ids[i-1]),b=raw.get(ids[i]),d=length(a,b),start=calls[i-1],end=calls[i];
      if(d<190||d>1750||end<=start||length(a,from[start])>80||length(b,from[end])>80)continue;
      const points=from.slice(start,end+1);
      let meters=0;for(let j=1;j<points.length;j++)meters+=length(points[j-1],points[j]);
      if(meters>d*1.74+65||meters<d*.72||meters>2150)continue;
      const guide={meters,origin:shape.i,points:samples(points,22)};
      guide.distance=p=>distanceTo(p,guide.points);
      // Only override a walk that actually doubles back through a recent
      // call on a different street. Ordinary shared trunks are left alone.
      guide.previous=ids.slice(Math.max(0,i-3),i-1).filter(id=>guide.distance(raw.get(id))>80);
      if(!guide.previous.length)continue;
      guide.previousPlaces=guide.previous.map(id=>idFor.get(id));
      ref[i]=guide;
      const k=pair(idFor.get(ids[i-1]),idFor.get(ids[i])),old=byPair.get(k);
      if(!old||guide.origin<old.origin||guide.origin===old.origin&&guide.meters<old.meters)byPair.set(k,guide);
    }
    if(ref.length)chosen.set(p.key,ref);
  }
  return {leg:(r,a,b)=>maps.get(r)?.get(pair(a,b)),pattern:(p,i)=>chosen.get(p)?.[i]};
}

// Both graph construction and trip highlighting use the same evidence.
// Each supplies its own way to read edges and search for an alternative.
export function preferShapeWalk(current,guide,{recent,edgeFor,points,meters,search}){
  if(!guide||current.length<2||!recent.size||!current.some(item=>{
    const {a,b}=edgeFor(item);return recent.has(a)||recent.has(b);
  }))return current;
  const loss=separateFrom(guide,points(current));
  if(loss<57)return current;
  const candidate=search(guide);
  if(!candidate?.length||meters(candidate)>guide.meters*1.27+76)return current;
  return separateFrom(guide,points(candidate))<Math.min(55,loss*.62)?candidate:current;
}
