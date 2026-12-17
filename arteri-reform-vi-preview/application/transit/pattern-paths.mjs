import {passengerAccess} from './station-services.mjs';
import {preferShapeWalk} from '../cartography/trip-guides.mjs';

const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);

export class Frontier {
  data=[];
  push(item){
    const q=this.data;let i=q.length;q.push(item);
    while(i){const p=(i-1)>>>1;if(q[p].f<=item.f)break;q[i]=q[p];i=p;}
    q[i]=item;
  }
  pop(){
    const q=this.data,top=q[0],last=q.pop();if(!q.length)return top;
    let i=0;
    while(i*2+1<q.length){
      let c=i*2+1;if(c+1<q.length&&q[c+1].f<q[c].f)c++;
      if(last.f<=q[c].f)break;q[i]=q[c];i=c;
    }
    q[i]=last;return top;
  }
}

// For branches between the same two calls, prefer geometry near the actual
// trip shape. A spatial index makes the comparison local even for long routes.
function shapeGuide(shapes){
  if(!shapes.length)return null;
  const cell=165,bin=new Map(),key=(x,y)=>x+':'+y;
  const add=(x,y)=>{
    const k=key(Math.floor(x/cell),Math.floor(y/cell));
    let b=bin.get(k);if(!b)bin.set(k,b=[]);
    b.push([x,y]);
  };
  for(const {points} of shapes)for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],n=Math.max(1,Math.ceil(dist(a,b)/56));
    for(let k=0;k<=n;k++)add(a[0]+(b[0]-a[0])*k/n,a[1]+(b[1]-a[1])*k/n);
  }
  return p=>{
    const x=Math.floor(p[0]/cell),y=Math.floor(p[1]/cell);let min=260;
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      for(const pt of bin.get(key(x+i,y+j))||[])min=Math.min(min,dist(pt,p));
    }
    return Math.min(3.7,Math.max(0,min-50)/55);
  };
}

export function patternPaths(patterns,roads,stops,geometry,selected,guides=null){
  const nets=new Map(),shapes=new Map(geometry.filter(s=>s.key).map(s=>[s.key,s]));
  const nodes=new Map(),anchors=new Map();
  for(const [i,e] of roads.entries()){
    nodes.set(e.a,e.raw[0]);nodes.set(e.b,e.raw.at(-1));
    for(const r of e.routes){
      let net=nets.get(r);if(!net)nets.set(r,net=new Map());
      for(const [a,b,k] of [[e.a,e.b,i+1],[e.b,e.a,-i-1]]){
        let adj=net.get(a);if(!adj)net.set(a,adj=[]);
        adj.push({b,k,e});
      }
    }
  }
  for(const stop of stops)for(const id of stop.stopIds)anchors.set(id,stop.stations);
  const results=Object.create(null);
  for(const p of patterns){
    if(!selected.has(p.route))continue;
    const net=nets.get(p.route);
    if(!net||p.stops.length<2){results[p.key]=[];continue;}
    const guide=shapeGuide((p.shapeKeys||[]).map(k=>shapes.get(k)).filter(Boolean)),costs=new Map();
    const edgeCost=(k,e)=>{
      k=Math.abs(k);if(costs.has(k))return costs.get(k);
      let penalty=0;
      if(guide){
        const parts=Array.from({length:Math.min(5,e.raw.length)},(_,i)=>e.raw[Math.floor(i*(e.raw.length-1)/Math.max(1,Math.min(5,e.raw.length)-1))]);
        penalty=parts.reduce((s,xy)=>s+guide(xy),0)/parts.length;
      }
      const c=e.meters*(1+penalty+(e.estimate?2:0))+2;
      costs.set(k,c);return c;
    };
    const find=(a,b,local=null)=>{
      if(a===b)return [];
      const goal=nodes.get(b);
      if(!goal||!net.has(a))return [];
      const q=new Frontier(),score=new Map([[a,0]]),via=new Map();
      q.push({v:a,d:0,f:dist(nodes.get(a),goal)});
      while(q.data.length){
        const {v,d}=q.pop();if(d!==score.get(v))continue;
        if(v===b){
          const walk=[];
          for(let w=b;w!==a;){
            const prev=via.get(w);walk.push(prev.k);w=prev.v;
          }
          return walk.reverse();
        }
        for(const hop of net.get(v)||[]){
          let scoreHere=edgeCost(hop.k,hop.e);
          if(local){
            const raw=hop.e.raw,penalty=(local.distance(raw[0])+local.distance(raw[raw.length>>1])+local.distance(raw.at(-1)))/3;
            if(penalty>215)continue;
            scoreHere=hop.e.meters*(1+Math.max(0,penalty-26)/32)+2;
          }
          const n=d+scoreHere;
          if(n>=(score.get(hop.b)??Infinity))continue;
          score.set(hop.b,n);via.set(hop.b,{v,k:hop.k});
          q.push({v:hop.b,d:n,f:n+dist(nodes.get(hop.b),goal)});
        }
      }
      return [];
    };
    const calls=p.stops.map(id=>anchors.get(id)?.find(s=>s.routes.includes(p.route))?.node),walk=[];
    for(let i=1;i<calls.length;i++)if(calls[i-1]!=null&&calls[i]!=null){
      const a=calls[i-1],b=calls[i],local=guides?.pattern(p.key,i);
      let chosen=find(a,b);
      if(local){
        const edgeFor=k=>roads[Math.abs(k)-1];
        const recent=new Set(local.previous.map(id=>anchors.get(id)?.find(s=>s.routes.includes(p.route))?.node)
          .filter(id=>id!=null&&id!==a&&id!==b));
        chosen=preferShapeWalk(chosen,local,{recent,edgeFor,
          points:arcs=>arcs.flatMap(k=>k>0?edgeFor(k).raw:edgeFor(k).raw.slice().reverse()),
          meters:arcs=>arcs.reduce((m,k)=>m+edgeFor(k).meters,0),search:guide=>find(a,b,guide)});
      }
      walk.push(...chosen);
    }
    results[p.key]=walk;
  }
  return results;
}

// A two-way segment is highlighted once, with its direction left ambiguous.
export function patternSegments(path){
  if(!Array.isArray(path))return null;
  const set=new Map();
  for(const k of path){
    const i=Math.abs(k)-1,d=Math.sign(k);
    set.set(i,!set.has(i)||set.get(i)===d?d:0);
  }
  return set;
}

// Focus entire trips that actually serve these boarding points. The same
// selection feeds the geographic view and the compiled schematic.
export function stopService(patterns,stopIds){
  const selected=new Set(stopIds);
  const calls=patterns.filter(p=>p.stops.some((id,i)=>{
    if(!selected.has(id))return false;
    const {pickup,dropoff}=passengerAccess(p.access?.[i]);
    return pickup||dropoff;
  }));
  return {patterns:calls,routes:[...new Set(calls.map(p=>p.route))],
    shapeKeys:[...new Set(calls.flatMap(p=>p.shapeKeys||[]))],patternKeys:calls.map(p=>p.key)};
}
export function stopServiceSegments(layout,patterns){
  if(!layout?.patternPaths)return null;
  const segments=new Map();
  for(const p of patterns)for(const arc of layout.patternPaths[p.key]||[]){
    const i=Math.abs(arc)-1;
    let routes=segments.get(i);if(!routes)segments.set(i,routes=new Set());routes.add(p.route);
  }
  return segments;
}
