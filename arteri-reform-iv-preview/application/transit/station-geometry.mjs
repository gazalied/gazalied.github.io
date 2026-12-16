// Station extents describe the distribution of source boarding coordinates.
// They are derived geography, separate from stop positions and transfers.
import {project,geographicPoint} from '../maps/viewport.mjs';

const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
export const stationTolerance=Object.freeze({parentRadius:450,groupSpan:550,minLength:14,maxLength:220,maxWidth:28,minAspect:1.16});
const geographic=(point,origin)=>geographicPoint(point,{origin,offset:[0,0],unit:1});
const cache=new WeakMap();

function estimate(points,origin,coded){
  if(points.length<(coded?2:3))return null;
  const mid=[0,1].map(axis=>points.reduce((sum,p)=>sum+p[axis],0)/points.length);
  const centered=points.map(p=>p.map((v,i)=>v-mid[i]));
  const [xx,xy,yy]=centered.reduce(([a,b,c],[x,y])=>[a+x*x,b+x*y,c+y*y],[0,0,0]);
  const angle=Math.atan2(2*xy,xx-yy)/2,axis=[Math.cos(angle),Math.sin(angle)],normal=[-axis[1],axis[0]];
  const longitudinal=centered.map(([x,y])=>x*axis[0]+y*axis[1]);
  const transverse=centered.map(([x,y])=>x*normal[0]+y*normal[1]);
  const [lo,hi]=[Math.min(...longitudinal),Math.max(...longitudinal)];
  const [left,right]=[Math.min(...transverse),Math.max(...transverse)];
  const length=hi-lo,width=right-left;
  if(length<stationTolerance.minLength||length>stationTolerance.maxLength||
    width>stationTolerance.maxWidth||length<stationTolerance.minAspect*width)return null;
  const toGeo=([s,t])=>geographic(mid.map((v,i)=>v+s*axis[i]+t*normal[i]),origin);
  const ring=width>=2 ? [[lo,left],[hi,left],[hi,right],[lo,right],[lo,left]].map(toGeo) : null;
  return {kind:'linear',provenance:'gtfs-boarding-coordinate-extent',length,width,ring,
    axis:[toGeo([lo,0]),toGeo([hi,0])]};
}

export function resolveStations(feed){
  if(cache.has(feed))return cache.get(feed);
  const parents=new Map(feed.groups.map(g=>[g.id,g])),members=new Map(),byStop=new Map(),stations=new Map();
  const rejected=[];
  for(const stop of feed.stops){
    if(!stop.parent)continue;
    if(!parents.has(stop.parent)){rejected.push({id:stop.id,reason:'invalid-parent'});continue;}
    if(!members.has(stop.parent))members.set(stop.parent,[]);
    members.get(stop.parent).push(stop);
  }
  for(const [id,stops] of members){
    const parent=parents.get(id),origin=parent.xy??stops[0].xy;
    const placed=stops.map(s=>({stop:s,p:project(...s.xy,origin)}));
    const accepted=placed.filter(({stop,p})=>{
      const valid=Math.hypot(...p)<=stationTolerance.parentRadius;
      if(!valid)rejected.push({id:stop.id,reason:'parent-distance'});
      return valid;
    });
    if(!accepted.length)continue;
    if(accepted.some(a=>accepted.some(b=>distance(a.p,b.p)>stationTolerance.groupSpan))){
      for(const {stop} of accepted)rejected.push({id:stop.id,reason:'ambiguous-station-span'});
      continue;
    }
    const platforms=new Map();
    for(const {stop,p} of accepted){
      const code=stop.platform||'';
      if(!platforms.has(code))platforms.set(code,[]);
      platforms.get(code).push(p);
    }
    const extents=[];
    for(const [code,positions] of platforms){
      // Duplicate coordinates count once. Uncoded stops in a station with
      // coded platforms cannot form an independent physical envelope.
      if(!code&&platforms.size>1)continue;
      const points=[...new Map(positions.map(p=>[p.map(n=>Math.round(n*2)).join(','),p])).values()];
      const extent=estimate(points,origin,!!code);
      if(extent)extents.push({...extent,platform:code});
    }
    const kind=platforms.size>1?'separated-platforms':extents.length?'linear':'unresolved';
    const groupExtent=platforms.size>1&&accepted.length>=3?
      estimate(accepted.map(a=>a.p),origin,false):null;
    const station={id,name:parent.name,xy:origin,kind,stopIds:accepted.map(a=>a.stop.id),extents,groupExtent,
      routes:[...new Set(accepted.flatMap(a=>a.stop.routes))]};
    for(const {stop} of accepted)byStop.set(stop.id,station);
    stations.set(id,station);
  }
  const resolved={stations,byStop,rejected};cache.set(feed,resolved);return resolved;
}
