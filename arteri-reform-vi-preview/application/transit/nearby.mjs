import {project} from '../maps/viewport.mjs';

export function nearbyStopIndex(stops){
  if(!stops.length)return ()=>[];
  const cell=130,origin=stops[0].xy,grid=new Map(),points=new Map(),key=(x,y)=>x+':'+y;
  for(const stop of stops){
    const p=project(...stop.xy,origin),k=key(Math.floor(p[0]/cell),Math.floor(p[1]/cell));
    let bucket=grid.get(k);if(!bucket)grid.set(k,bucket=[]);
    bucket.push({stop,p});points.set(stop.id,{stop,p});
  }
  return (ids,ignore=[])=>{
    const exclude=new Set([...ids,...ignore]),best=new Map();
    for(const id of ids){
      const at=points.get(id);if(!at)continue;
      const {p,stop:{parent}}=at,[x,y]=p.map(n=>Math.floor(n/cell));
      for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++)for(const q of grid.get(key(x+u,y+v))||[]){
        const {id:other,parent:station}=q.stop;
        if(exclude.has(other)||parent&&parent===station)continue;
        const m=Math.round(Math.hypot(p[0]-q.p[0],p[1]-q.p[1]));
        if(m<=cell&&m<(best.get(other)?.meters??Infinity))best.set(other,{id:other,meters:m});
      }
    }
    return [...best.values()].sort((a,b)=>a.meters-b.meters).slice(0,5);
  };
}
