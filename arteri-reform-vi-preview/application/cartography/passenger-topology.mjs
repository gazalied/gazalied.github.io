import {edgeWriter,indexEdges,remapAnchors} from './passenger-graph.mjs';

const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const other=(e,v)=>e.a===v?e.b:e.a;
const pair=(a,b)=>a<b?a+':'+b:b+':'+a;
const signature=e=>JSON.stringify(e.routes);
const adjacency=edges=>{
  const adj=new Map();
  for(const e of edges)for(const u of [e.a,e.b]){
    let row=adj.get(u);if(!row)adj.set(u,row=[]);
    row.push(e);
  }
  return adj;
};
function boxOf(vertices,nodes){
  const ext=[Infinity,Infinity,-Infinity,-Infinity];
  for(const i of nodes){
    const [x,y]=vertices[i];
    ext[0]=Math.min(ext[0],x);ext[1]=Math.min(ext[1],y);
    ext[2]=Math.max(ext[2],x);ext[3]=Math.max(ext[3],y);
  }
  return ext;
}

// Opposite driving approaches sometimes leave and rejoin exactly the same
// passenger corridor. Compare their geographic footprint and boarding calls,
// rather than requiring a circuitous ramp to have a short driving length.
function removeUnservedArms(graph){
  const {vertices,edges,anchored}=graph,adj=adjacency(edges);
  const port=u=>anchored.has(u)||adj.get(u).length!==2||
    signature(adj.get(u)[0])!==signature(adj.get(u)[1])||adj.get(u).some(e=>e.estimate);
  const seen=new Set(),runs=new Map(),removed=new Set();
  for(const [u,list] of adj){
    if(!port(u))continue;
    for(const first of list){
      if(seen.has(first.i)||first.estimate)continue;
      const ids=[u],links=[];let e=first,v=u,m=0;
      while(e&&!seen.has(e.i)){
        seen.add(e.i);links.push(e.i);
        const next=other(e,v);m+=distance(vertices[v],vertices[next]);ids.push(next);v=next;
        if(port(v))break;
        e=adj.get(v).find(a=>a.i!==e.i);
      }
      const ext=boxOf(vertices,ids),width=Math.hypot(ext[2]-ext[0],ext[3]-ext[1]);
      if(u===v){
        // No boarding or exit occurs between leaving and returning here.
        if(width<540&&list.some(e=>!links.includes(e.i)&&e.routes.some(r=>first.routes.includes(r))))
          for(const l of links)removed.add(l);
        continue;
      }
      if(width>1450)continue;
      const key=pair(u,v)+'|'+signature(first);
      let row=runs.get(key);if(!row)runs.set(key,row=[]);
      row.push({u,v,m,width,links});
    }
  }
  for(const row of runs.values())if(row.length>1){
    row.sort((a,b)=>a.m-b.m);
    const best=row[0],separation=distance(vertices[best.u],vertices[best.v]);
    if(separation>1100)continue;
    for(const long of row.slice(1)){
      const near=long.width<Math.max(480,separation*1.28+160);
      const driveway=long.m>best.m*1.55&&long.width<Math.max(780,separation*1.4+200);
      if(near||driveway)for(const l of long.links)removed.add(l);
    }
  }
  return removed;
}

// An isolated boarding place can be surrounded by several entrance and
// exit ramps. Collapse the vehicle pocket into its real boarding point,
// retaining every distinct outer approach. This preserves connectivity
// per service; a road crossing without a shared path is never joined.
function stationPockets(graph,places,edges){
  const {vertices,anchored,marks,pinned}=graph,adj=adjacency(edges),mapping=new Map();
  const calls=new Map();
  for(const [i,mark] of marks)for(const a of mark.anchors){
    let row=calls.get(a.node);if(!row)calls.set(a.node,row=new Set());row.add(i);
  }
  const seeds=[...anchored].filter(u=>calls.has(u)&&adj.has(u)).sort((a,b)=>
    adj.get(b).length-adj.get(a).length||a-b);
  let pockets=0;
  for(const at of seeds){
    if(mapping.has(at)||pinned.has(at))continue;
    const own=calls.get(at),center=vertices[at];
    const serve=new Set(adj.get(at).filter(e=>!e.estimate).flatMap(e=>e.routes));
    if(!serve.size||serve.size>8)continue;
    const ownPlaces=[...own].map(i=>places[i]);
    const within=(v)=>{
      if(mapping.has(v)||pinned.has(v))return false;
      for(const i of calls.get(v)||[]){
        if(own.has(i))continue;
        const s=places[i];
        if(!ownPlaces.some(q=>q.parent&&q.parent===s.parent&&distance(q.raw,s.raw)<=125))return false;
      }
      return true;
    };
    const radii=serve.size<=2?[730,565,390,270]:[480,350,240];
    for(const radius of radii){
      const members=new Set([at]),q=[at];
      for(let i=0;i<q.length;i++)for(const e of adj.get(q[i])||[]){
        const v=other(e,q[i]);
        if(e.estimate||members.has(v)||distance(vertices[v],center)>radius||!within(v)||
           !e.routes.some(r=>serve.has(r)))continue;
        members.add(v);q.push(v);
      }
      if(q.length<7)continue;
      const inside=new Set(),exit=[],need=new Map();
      let blocked=false;
      const note=(r,v)=>{let a=need.get(r);if(!a)need.set(r,a=new Set());a.add(v);};
      for(const u of q){
        for(const id of calls.get(u)||[])for(const a of marks.get(id).anchors)if(a.node===u)note(a.r,u);
        for(const e of adj.get(u)||[]){
          const v=other(e,u);
          if(e.estimate||e.routes.some(r=>!serve.has(r))){blocked=true;break;}
          if(members.has(v))inside.add(e);
          else{exit.push({u,v,e});for(const r of e.routes)note(r,u);}
        }
        if(blocked)break;
      }
      if(blocked||inside.size<q.length||exit.length<2||exit.length>Math.max(6,serve.size*2))continue;
      // Each route must already connect all its outer approaches in the
      // pocket. A touch from a nearby, disconnected trip is not evidence.
      for(const [r,targets] of need){
        if(!exit.some(e=>e.e.routes.includes(r))){blocked=true;break;}
        const start=targets.values().next().value,visited=new Set([start]),walk=[start];
        for(let j=0;j<walk.length;j++)for(const e of adj.get(walk[j])||[]){
          const v=other(e,walk[j]);if(!inside.has(e)||!e.routes.includes(r)||visited.has(v))continue;
          visited.add(v);walk.push(v);
        }
        if([...targets].some(v=>!visited.has(v))){blocked=true;break;}
      }
      if(blocked)continue;
      for(const u of members)if(u!==at)mapping.set(u,at);
      pockets++;
      break;
    }
  }
  return {mapping,pockets};
}

// Collapse a group of interconnected turn lanes at a junction. The
// cluster is anchored to its real boarding place when it has one;
// otherwise place it between the points where the routes actually join.
function simplifyJunctionFans(graph,places,edges,mapping,design){
  const {vertices,marks,pinned}=graph,by=adjacency(edges),calls=new Map(),ports=new Map();
  for(const [id,m] of marks)for(const a of m.anchors){
    let row=calls.get(a.node);if(!row)calls.set(a.node,row=new Set());row.add(id);
  }
  for(const [u,arms] of by){
    if(arms.length<3||pinned.has(u))continue;
    const distinct=new Set(arms.flatMap(e=>e.routes));
    if(distinct.size>=2)ports.set(u,{weight:arms.length+Math.log2(distinct.size)});
  }
  const choices=[...ports].sort((a,b)=>b[1].weight-a[1].weight||a[0]-b[0]),used=new Set();
  let fans=0;
  for(const [u] of choices){
    if(mapping.has(u)||used.has(u))continue;
    const center=vertices[u];
    for(const radius of [260,190,125]){
      const found=new Set([u]),queue=[u];
      for(let i=0;i<queue.length&&queue.length<=42;i++)for(const e of by.get(queue[i])||[]){
        if(e.estimate)continue;
        const v=other(e,queue[i]);
        if(found.has(v)||used.has(v)||mapping.has(v)||pinned.has(v)||distance(vertices[v],center)>radius)continue;
        found.add(v);queue.push(v);
      }
      if(queue.length<5||queue.length>42||queue.filter(v=>ports.has(v)).length<2)continue;
      const boarded=queue.filter(id=>calls.has(id));
      if(boarded.length>1){
        // Several source IDs may describe one boarding position, but
        // never sweep separate adjacent stops or crossings into a hub.
        const actual=boarded.flatMap(id=>[...calls.get(id)].map(i=>places[i].raw));
        if(actual.some(a=>actual.some(b=>distance(a,b)>59)))continue;
      }
      const inside=new Set(),outside=[],uses=new Map();
      let invalid=false;
      const need=(r,v)=>{let a=uses.get(r);if(!a)uses.set(r,a=new Set());a.add(v);};
      for(const v of queue){
        for(const id of calls.get(v)||[])for(const a of marks.get(id).anchors)if(a.node===v)need(a.r,v);
        for(const e of by.get(v)){
          if(e.estimate){invalid=true;break;}
          if(found.has(other(e,v)))inside.add(e);
          else{
            outside.push({v,e});
            for(const r of e.routes)need(r,v);
          }
        }
        if(invalid)break;
      }
      // Only tidy an area with a redundant turn, not a small grid of
      // streets feeding separate directions. Each outgoing service must
      // have an existing walk through the same connected area.
      if(invalid||inside.size<queue.length||outside.length<3||outside.length>11)continue;
      for(const [r,target] of uses){
        if(!outside.some(({e})=>e.routes.includes(r))){invalid=true;break;}
        if(target.size<2)continue;
        const seed=target.values().next().value,vis=[seed],seen=new Set(vis);
        for(let i=0;i<vis.length;i++)for(const e of by.get(vis[i])){
          const v=other(e,vis[i]);
          if(!inside.has(e)||!e.routes.includes(r)||seen.has(v))continue;
          seen.add(v);vis.push(v);
        }
        if([...target].some(v=>!seen.has(v))){invalid=true;break;}
      }
      if(invalid)continue;
      const crossing=outside.map(({v,e})=>{
        const q=vertices[other(e,v)],m=distance(q,center)||1;
        return [q,(Math.min(16,e.routes.length)+2)/m];
      });
      // Draw joins on the existing approaches, not at a synthetic road
      // crossing. An occupied node stays at an actual boarding anchor.
      const preserved=[];
      for(let i=0;i<outside.length;i++)for(let j=0;j<i;j++){
        const {e:a,v:u}=outside[i],{e:b,v:v}=outside[j];
        if(!a.routes.some(r=>b.routes.includes(r)))continue;
        const from=other(a,u),to=other(b,v),aPt=design[from],bPt=design[to];
        const chord=distance(aPt,bPt);if(chord<120)continue;
        const separate=segmentDistance(design[u],aPt,bPt)+segmentDistance(design[v],aPt,bPt);
        // A true through run must stay clear. Shifting its junction onto a
        // neighbouring turn lane would create a new zigzag for every bus.
        if(separate<=Math.min(145,chord*.29)&&distance(vertices[u],vertices[v])<450)
          preserved.push({aPt,bPt,limit:Math.max(54,separate*.65+32)});
      }
      const eligible=v=>preserved.every(({aPt,bPt,limit})=>segmentDistance(design[v],aPt,bPt)<=limit);
      const options=(boarded.length?boarded:queue.filter(v=>ports.has(v))).filter(eligible);
      if(!options.length)continue;
      const best=options.reduce((best,v)=>{
        const cost=crossing.reduce((s,[q,k])=>s+k*distance(q,vertices[v])**2,0)+
          found.size*1.6*distance(design[v],vertices[v]);
        return !best||cost<best.cost?{v,cost}:best;
      },null).v;
      for(const v of queue){used.add(v);if(v!==best)mapping.set(v,best);}
      fans++;
      break;
    }
  }
  return fans;
}

export function passengerTopology(graph,places){
  const removed=removeUnservedArms(graph);
  const edges=graph.edges.filter(e=>!removed.has(e.i));
  const {mapping,pockets}=stationPockets(graph,places,edges);
  if(!removed.size&&!pockets)return graph;
  const mapped=u=>mapping.get(u)??u,writer=edgeWriter();
  for(const e of edges)writer.add(mapped(e.a),mapped(e.b),e.routes,e.estimate);
  return {...graph,edges:indexEdges(writer.edges),anchored:remapAnchors(graph,mapped),
    passengerPockets:pockets,vehicleEdgesRemoved:removed.size};
}

export function settlePassengerJoins(graph,places,design){
  const mapping=new Map(),fans=simplifyJunctionFans(graph,places,graph.edges,mapping,design);
  if(!fans)return graph;
  const mapped=u=>mapping.get(u)??u,writer=edgeWriter();
  for(const e of graph.edges)writer.add(mapped(e.a),mapped(e.b),e.routes,e.estimate);
  return {...graph,edges:indexEdges(writer.edges),anchored:remapAnchors(graph,mapped),junctionFans:fans};
}

// Stage after drawing compression: agreement on both graph endpoints
// proves that a redundant arm has no intervening boarding stop. Match
// individual services as a short route-only ramp can duplicate a section
// already carried by a shared line.
export function mergeApproachArcs(roads){
  const groups=new Map();
  for(const [i,e] of roads.entries()){
    if(e.estimate||e.a===e.b)continue;
    const k=pair(e.a,e.b),row=groups.get(k)||[];
    row.push({i,e});groups.set(k,row);
  }
  const covered=new Map();
  for(const group of groups.values()){
    if(group.length<2)continue;
    group.sort((a,b)=>a.e.meters-b.e.meters||a.i-b.i);
    const best=group[0].e;
    for(const {i,e} of group.slice(1)){
      const sh=distance(best.raw[0],best.raw.at(-1));
      if(sh>3800||e.meters>Math.max(2500,sh*2.4+240))continue;
      const max=clampRoom(sh);
      const near=e.raw.every(p=>best.raw.some((q,j)=>j&&segmentDistance(p,best.raw[j-1],q)<=max));
      if(!near)continue;
      if(!e.routes.some(id=>best.routes.includes(id)))continue;
      const symmetric=e.meters<=best.meters*1.21+65;
      const overlap=best.raw.every(p=>e.raw.some((q,j)=>j&&segmentDistance(p,e.raw[j-1],q)<=max));
      if(symmetric&&!overlap)continue;
      // Distinct services with wider footprints can have real parallel
      // roads between the same places. Collapse only the common codes.
      const common=e.routes.filter(r=>best.routes.includes(r));
      covered.set(i,new Set(common));
    }
  }
  return roads.flatMap((e,i)=>{
    const omit=covered.get(i);if(!omit)return [e];
    const routes=e.routes.filter(r=>!omit.has(r));
    return routes.length?[{...e,routes}]:[];
  });
}
const clampRoom=span=>Math.min(520,Math.max(230,span*.29+55));
function segmentDistance(p,a,b){
  const dx=b[0]-a[0],dy=b[1]-a[1],t=Math.min(1,Math.max(0,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(p[0]-a[0]-dx*t,p[1]-a[1]-dy*t);
}
