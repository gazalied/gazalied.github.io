import {alignThroughRuns} from './schematic-layout.mjs';
import {edgeWriter,indexEdges,remapAnchors} from './passenger-graph.mjs';
const dist=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const clamp=(v,a,b)=>Math.max(a,Math.min(v,b));
const chord=(a,b)=>{const n=dist(a,b)||1;return [(b[0]-a[0])/n,(b[1]-a[1])/n];};
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const along=(p,a,v)=>(p[0]-a[0])*v[0]+(p[1]-a[1])*v[1];
const on=(a,v,t)=>[a[0]+v[0]*t,a[1]+v[1]*t];

// Find through streets before splitting them into drawing segments by route
// membership. Entry and exit points for other lines move with the trunk.
export function straightenStreets(graph,step){
  const {vertices,edges,pinned}=graph,adj=new Map(),pair=new Map();
  for(const e of edges)for(const x of [e.a,e.b]){
    let a=adj.get(x);if(!a)adj.set(x,a=[]);a.push(e);
  }
  const other=(e,x)=>e.a===x?e.b:e.a;
  const at=(e,x)=>e.i*2+Number(x===e.b);
  for(const [x,arcs] of adj){
    if(arcs.length<2)continue;
    const choices=[],p=vertices[x];
    for(let i=0;i<arcs.length;i++)for(let j=i+1;j<arcs.length;j++){
      const a=arcs[i],b=arcs[j],u=chord(p,vertices[other(a,x)]),v=chord(p,vertices[other(b,x)]),d=-dot(u,v);
      const shared=a.routes.filter(r=>b.routes.includes(r)).length;
      if(shared&&d>(arcs.length===2?-.65:.75))choices.push({a,b,score:d*5+Math.log1p(shared)*2.4});
    }
    choices.sort((a,b)=>b.score-a.score||a.a.i-b.a.i||a.b.i-b.b.i);
    for(const {a,b} of choices)if(!pair.has(at(a,x))&&!pair.has(at(b,x))){
      pair.set(at(a,x),b);pair.set(at(b,x),a);
    }
  }
  const used=new Uint8Array(edges.length),moves=new Map(),chains=[];
  function trace(start,edge){
    let e=edge,x=start;const nodes=[start],legs=[];
    while(e&&!used[e.i]){
      used[e.i]=1;legs.push(e);x=other(e,x);nodes.push(x);e=pair.get(at(e,x));
    }
    if(nodes.length<4)return;
    chains.push({ids:nodes,legs});
    const raw=nodes.map(n=>vertices[n]),steps=[0];
    for(let i=1;i<raw.length;i++)steps.push(steps.at(-1)+dist(raw[i-1],raw[i]));
    if(steps.at(-1)<155)return;
    const anchors=[0];
    for(let i=1;i<nodes.length-1;i++)if(pinned.has(nodes[i]))anchors.push(i);
    anchors.push(nodes.length-1);
    const stack=anchors.slice(1).map((b,i)=>[anchors[i],b]);
    while(stack.length){
      const [i,j]=stack.pop();if(j-i<2)continue;
      const a=raw[i],b=raw[j],size=dist(a,b),u=chord(a,b),span=steps[j]-steps[i];
      const tol=clamp(42+span*.033,54,200);
      let worst=tol,k=-1;
      for(let v=i+1;v<j;v++){
        const distance=dist(raw[v],on(a,u,clamp(along(raw[v],a,u),0,size)));
        if(distance>worst){worst=distance;k=v;}
      }
      if(k>=0){stack.push([i,k],[k,j]);continue;}
      if(size<span*.56)continue;
      for(let v=i+1;v<j;v++){
        const id=nodes[v];if(pinned.has(id))continue;
        // Monotone positions prevent small direction reversals at ramp seams.
        const t=size*(steps[v]-steps[i])/span;
        const pos=on(a,u,t),weight=Math.min(6,span/220)+Math.max(legs[v-1].routes.length,legs[v].routes.length)*.8;
        const prior=moves.get(id);
        if(!prior||weight>prior.weight)moves.set(id,{pos,weight});
      }
    }
  }
  for(const e of edges)if(!used[e.i]&&(!pair.has(at(e,e.a))||!pair.has(at(e,e.b))))trace(pair.has(at(e,e.a))?e.b:e.a,e);
  for(const e of edges)if(!used[e.i])trace(e.a,e);
  const design=vertices.map((p,i)=>moves.get(i)?.pos||p);
  const fit=alignThroughRuns(design,chains,graph,step);
  // A geometric guide may straighten a run, but its influence cannot carry
  // streets across neighbouring blocks. Keep this bound on total movement.
  const positions=fit.positions.map((p,i)=>{
    const a=vertices[i],d=dist(a,p),limit=pinned.has(i)?45:graph.anchored.has(i)?185:236;
    return d>limit?on(a,chord(a,p),limit):p;
  });
  return {...fit,positions};
}

// A dense interchange can have many small vehicle paths for the same few
// joins (turn lanes, driveways and U-turns). Draw those joins at one junction
// if the approaches already meet in the shaped graph. Independent crossings
// and stations stay independent.
export function settleJunctions(graph){
  const {vertices,edges,pinned,anchored}=graph,adj=new Map();
  for(const e of edges)if(!e.estimate)for(const [a,b] of [[e.a,e.b],[e.b,e.a]]){
    if(!adj.has(a))adj.set(a,[]);
    adj.get(a).push({b,e,m:dist(vertices[a],vertices[b])});
  }
  const forks=new Map();
  for(const [x,arms] of adj){
    if(arms.length<3||pinned.has(x))continue;
    const uses=new Map();
    for(const {e} of arms)for(const r of e.routes)uses.set(r,(uses.get(r)||0)+1);
    const repeats=[...uses.values()].filter(n=>n>=3).length;
    if(uses.size<3||!repeats&&arms.length<4)continue;
    forks.set(x,{size:uses.size,weight:arms.length+repeats*2});
  }
  const merged=new Map(),centers=[];
  const seeds=[...forks].sort((a,b)=>b[1].weight-a[1].weight||b[1].size-a[1].size||a[0]-b[0]);
  for(const [x,fork] of seeds){
    if(merged.has(x))continue;
    const nearby=[],seen=new Set([x]),queue=[[x,0]],p=vertices[x];
    const radius=clamp(55+fork.size*4,68,125);
    let sx=0,sy=0,weight=0,otherForks=0;
    for(let i=0;i<queue.length;i++){
      const [u,m]=queue[i],f=forks.get(u);nearby.push(u);
      if(f){const w=f.weight;sx+=vertices[u][0]*w;sy+=vertices[u][1]*w;weight+=w;otherForks++;}
      for(const {b,m:t} of adj.get(u)||[]){
        if(seen.has(b)||merged.has(b)||pinned.has(b)||dist(vertices[b],p)>radius||m+t>radius*1.7)continue;
        seen.add(b);queue.push([b,m+t]);
      }
    }
    if(otherForks<3||nearby.length<7||nearby.filter(id=>anchored.has(id)).length>1)continue;
    const group=new Set(nearby),inside=new Set(),outside=new Set(),ports=new Set();
    for(const id of nearby)for(const {b,e} of adj.get(id)||[]){
      for(const r of e.routes)(group.has(b)?inside:outside).add(r);
      if(!group.has(b))ports.add(b);
    }
    // Keep a tiny local service independent when it would otherwise be
    // swallowed whole by a busier road junction.
    if(ports.size<3||[...inside].some(r=>!outside.has(r)))continue;
    const at=vertices.push([sx/weight,sy/weight])-1;
    pinned.add(at);centers.push(vertices[at]);
    for(const id of nearby)merged.set(id,at);
  }
  if(!merged.size)return graph;
  const unique=edgeWriter(),map=id=>merged.get(id)??id;
  for(const e of edges)unique.add(map(e.a),map(e.b),e.routes,e.estimate);
  return {...graph,centers,anchored:remapAnchors(graph,map),edges:indexEdges(unique.edges)};
}

// An approach to an end stop can pass its destination, turn around and come
// back beside the trunk. Show the passenger's branch once, without the drive.
export function trimEndApproaches(graph,step){
  const {vertices,edges,marks,anchored,pinned}=graph,adj=new Map();
  for(const e of edges)for(const id of [e.a,e.b]){
    if(!adj.has(id))adj.set(id,[]);adj.get(id).push(e);
  }
  const removed=new Set(),shorter=edgeWriter(),seen=new Set();
  let trimmedApproaches=0;
  const other=(e,a)=>e.a===a?e.b:e.a;
  for(const m of marks.values())for(const {node:end} of m.anchors){
    if(seen.has(end)||pinned.has(end)||adj.get(end)?.length!==1)continue;
    seen.add(end);
    const first=adj.get(end)[0];
    if(first.estimate)continue;
    const services=new Set(first.routes),same=e=>e.routes.length===services.size&&e.routes.every(r=>services.has(r));
    const path=[],run=[end];let e=first,u=end,m=0;
    while(e&&!removed.has(e.i)&&path.length<90&&same(e)&&!e.estimate){
      path.push(e);const v=other(e,u);
      m+=dist(vertices[u],vertices[v]);run.push(v);u=v;
      const next=adj.get(u);
      if(anchored.has(u)||pinned.has(u)||next.length!==2)break;
      e=next.find(v=>v!==e);
    }
    if(run.length<4||!adj.get(u).some(e=>e.routes.some(r=>!services.has(r))))continue;
    const start=vertices[u],target=vertices[end],direct=dist(start,target);
    const short=direct<Math.max(720,step*16);
    if(direct>step*39||m<Math.max(direct*(short?1.12:1.6),direct+step*(short?1.55:4)))continue;
    for(const e of path)removed.add(e.i);
    shorter.add(end,u,services,false);trimmedApproaches++;
  }
  if(!trimmedApproaches)return graph;
  for(const e of edges)if(!removed.has(e.i))shorter.add(e.a,e.b,e.routes,e.estimate);
  return {...graph,edges:indexEdges(shorter.edges),trimmedApproaches};
}
