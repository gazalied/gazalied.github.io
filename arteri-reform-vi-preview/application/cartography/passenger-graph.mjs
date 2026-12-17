import {preferShapeWalk} from './trip-guides.mjs';

const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const edgeKey=(a,b)=>a<b?a+':'+b:b+':'+a;
export function edgeWriter(){
  const edges=new Map();
  return {edges,add(a,b,routes,estimate){
    if(a===b)return;
    if(a>b)[a,b]=[b,a];
    const key=edgeKey(a,b);
    let e=edges.get(key);
    if(!e){e={a,b,routes:new Set(),estimate};edges.set(key,e);}
    for(const id of routes)e.routes.add(id);
    e.estimate&&=estimate;
  }};
}
export const indexEdges=edges=>[...edges.values()].map((e,i)=>({...e,i,routes:[...e.routes]}));

class Queue {
  items=[];
  push(node,priority,d){
    const a=this.items,p={node,priority,d};let i=a.length;a.push(p);
    while(i){const j=(i-1)>>>1;if(a[j].priority<=priority)break;a[i]=a[j];i=j;}a[i]=p;
  }
  pop(){
    const a=this.items,first=a[0],p=a.pop();if(!a.length)return first;
    let i=0;
    while(i*2+1<a.length){
      let j=i*2+1;if(j+1<a.length&&a[j+1].priority<a[j].priority)j++;
      if(p.priority<=a[j].priority)break;
      a[i]=a[j];i=j;
    }
    a[i]=p;return first;
  }
}

// Construct one undirected drawing path for a consecutive pair of calls.
// The original directed trips still supply the stop order and arrow direction.
function walk(a,b,network,vertices,guide=null){
  if(a===b)return [];
  const queue=new Queue(),cost=new Map([[a,0]]),via=new Map();
  const target=vertices[b],remain=id=>dist(vertices[id],target);
  queue.push(a,remain(a),0);
  const cache=new Map(),offset=id=>{
    if(!cache.has(id))cache.set(id,guide.distance(vertices[id]));
    return cache.get(id);
  };
  while(queue.items.length){
    const {node:u,d}=queue.pop();if(d!==cost.get(u))continue;
    if(u===b){
      const path=[];let x=b;
      while(x!==a){const e=via.get(x);path.push(e);x=e.a===x?e.b:e.a;}
      return path;
    }
    for(const e of network.adj.get(u)||[]){
      const v=e.a===u?e.b:e.a;
      if(e.estimate)continue;
      const deviation=guide?Math.max(0,(offset(u)+offset(v))*.5-26):0;
      if(deviation>190)continue;
      const n=d+e.m*(e.routes.length>1?1:1.12)*(1+deviation/31);
      if(n>=(cost.get(v)??Infinity))continue;
      cost.set(v,n);via.set(v,e);queue.push(v,n+remain(v),n);
    }
  }
  return null;
}

function pathPoints(edges,a,vertices){
  const points=[];
  for(const e of edges.slice().reverse()){points.push(vertices[a]);a=e.a===a?e.b:e.a;}
  points.push(vertices[a]);return points;
}
function shapeWalk(path,a,b,network,vertices,guide,at){
  if(!guide||path.length<2)return path;
  const recent=new Set(guide.previousPlaces.map(id=>at.get(id)).filter(id=>id!=null&&id!==a&&id!==b));
  return preferShapeWalk(path,guide,{recent,edgeFor:e=>e,points:edges=>pathPoints(edges,a,vertices),
    meters:edges=>edges.reduce((m,e)=>m+e.m,0),search:guide=>walk(a,b,network,vertices,guide)});
}

function stationNodes(network,stations,vertices,tolerance){
  const at=new Map(),point=new Map();
  for(const s of stations){
    // Pick a point on a corridor of this service, never an unrelated
    // intersecting line. The point remains a graph vertex during layout.
    let best=tolerance,id=null;
    for(const v of network.adj.keys()){
      const d=dist(vertices[v],s.raw);
      if(d<best){best=d;id=v;}
    }
    if(id===null)id=vertices.push(s.raw)-1;
    at.set(s.id,id);point.set(s.id,best);
  }
  return {at,point};
}

export async function passengerGraph(graph,places,patterns,info,step,report,yielding,guides=null,audit=null){
  const {vertices}=graph,networks=new Map(),byRoute=new Map(),byStop=new Map(),calls=new Map();
  const spans=new Map();
  for(const e of graph.edges){
    e.m=dist(vertices[e.a],vertices[e.b]);
    for(const r of e.routes){
      let net=networks.get(r);if(!net)networks.set(r,net={adj:new Map(),edges:[],meters:0});
      net.edges.push(e);net.meters+=e.m;
      for(const a of [e.a,e.b]){
        let part=net.adj.get(a);if(!part)net.adj.set(a,part=[]);part.push(e);
      }
    }
  }
  for(const s of places){
    for(const id of s.stopIds)byStop.set(id,s);
    for(const r of s.carried){if(!byRoute.has(r))byRoute.set(r,[]);byRoute.get(r).push(s);}
  }
  for(const p of patterns){
    if(!info.kind.has(p.route))continue;
    if(!calls.has(p.route))calls.set(p.route,[]);
    const stopIds=p.stops.map(id=>byStop.get(id)?.id).filter(id=>id!=null);
    if(stopIds.length)calls.get(p.route).push(stopIds);
  }
  for(const runs of calls.values())runs.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const signatures=new Map();
  for(const [r,runs] of calls){
    if(!networks.has(r))continue;
    const sig=JSON.stringify([info.kind.get(r),[...new Set(runs.map(ids=>JSON.stringify(ids)))].sort()]);
    let group=signatures.get(sig);if(!group)signatures.set(sig,group=[]);group.push(r);
  }
  // Equivalent published codes may use one set of drawing walks where both
  // already cover the same shaped corridor. Preserve all service IDs and calls.
  for(const group of signatures.values())group.sort((a,b)=>info.priority.get(a)-info.priority.get(b));
  const families=new Map();
  for(const list of signatures.values())for(const r of list){
    const a=networks.get(r);let equivalent=null;
    for(const id of list){
      if(id===r)break;
      const b=networks.get(id);
      const shared=a.edges.reduce((m,e)=>m+(e.routes.includes(id)&&!e.estimate?e.m:0),0);
      if(shared>0&&shared>=Math.max(a.meters,b.meters)*.55){equivalent=families.get(id)||id;break;}
    }
    families.set(r,equivalent||r);
  }
  const pathCache=new Map(),cover=edgeWriter(),anchorRefs=new Map(),marks=new Map();
  const fallbackRoutes=new Set();
  let routed=0,fallback=0;
  const keep=(id,node,r,near)=>{
    let list=anchorRefs.get(id);if(!list)anchorRefs.set(id,list=[]);
    list.push({node,r,near});
  };
  for(const [i,r] of info.routes.entries()){
    const net=networks.get(families.get(r)||r),stations=byRoute.get(r)||[],runs=calls.get(r)||[];
    if(!net)continue;
    const master=families.get(r)||r;
    let compiled=pathCache.get(master);
    if(!compiled){
      const {at,point}=stationNodes(net,stations,vertices,Math.max(270,step*3));
      const used=new Map(),runsUsed=[];
      for(const ids of runs)for(let k=1;k<ids.length;k++){
        const left=ids[k-1],right=ids[k],a=at.get(left),b=at.get(right);
        if(left===right||a==null||b==null||a===b)continue;
        const key=edgeKey(left,right);if(used.has(key))continue;
        let path=walk(a,b,net,vertices);
        if(!path){
          path=[{a,b,estimate:true,m:dist(vertices[a],vertices[b]),routes:[r]}];
          fallback++;
        }else{
          routed++;
          path=shapeWalk(path,a,b,net,vertices,guides?.leg(r,left,right),at);
        }
        used.set(key,path);runsUsed.push(...path);
      }
      // Incomplete schedules sometimes provide shapes but no stop pairs.
      // Draw their available geometry rather than silently omitting a route.
      compiled={at,point,edges:runsUsed.length?runsUsed:net.edges};
      pathCache.set(master,compiled);
    }
    for(const s of stations){
      const n=compiled.at.get(s.id);
      if(n!=null)keep(s.id,n,r,compiled.point.get(s.id));
    }
    audit?.('passenger-route',{route:r,master,edges:compiled.edges});
    for(const e of compiled.edges){cover.add(e.a,e.b,[r],e.estimate);if(e.estimate)fallbackRoutes.add(r);}
    if((i+1)%32===0){report({name:'Connect routes in stop order',percent:58+Math.floor(17*(i+1)/info.routes.length),done:i+1,total:info.routes.length});await yielding();}
  }

  const degreeByRoute=new Map();
  for(const e of cover.edges.values())for(const id of e.routes){
    if(!degreeByRoute.has(id))degreeByRoute.set(id,new Set());
    const list=degreeByRoute.get(id);list.add(e.a);list.add(e.b);
  }
  const refs=new Int32Array(vertices.length);refs.fill(-1);
  const find=x=>{let a=x;while(refs[a]>=0)a=refs[a];while(x!==a){const n=refs[x];refs[x]=a;x=n;}return a;};
  for(const [id,parts] of anchorRefs){
    const active=parts.filter(p=>degreeByRoute.get(p.r)?.has(p.node));
    if(!active.length)continue;
    // Treat a stop explicitly shared in the feed as an anchor for both
    // routes. Do not fuse distant paths when a source shape misses a stop.
    active.sort((a,b)=>a.near-b.near||a.node-b.node);
    const pivot=active[0],partsByKind=new Map();
    for(const p of active){
      const kind=info.kind.get(p.r);
      if(!partsByKind.has(kind))partsByKind.set(kind,p);
      const ref=partsByKind.get(kind),a=find(ref.node),b=find(p.node);
      if(a!==b&&dist(vertices[a],vertices[b])<Math.max(95,step*2.2))refs[b]=a;
    }
    marks.set(id,{node:pivot.node,anchors:active});
  }
  const folded=edgeWriter();
  for(const e of cover.edges.values())folded.add(find(e.a),find(e.b),e.routes,e.estimate);
  const touched=new Set([...folded.edges.values()].flatMap(e=>[e.a,e.b]));
  for(const m of marks.values()){
    m.node=find(m.node);m.anchors=m.anchors.map(({node,r})=>({node:find(node),r})).filter(a=>touched.has(a.node));
    if(!touched.has(m.node))m.node=m.anchors[0]?.node;
  }
  const anchored=new Set([...marks.values()].flatMap(m=>m.anchors.map(a=>a.node)));
  for(const p of places)for(const r of p.carried){
    if(!spans.has(r))spans.set(r,[]);
    if(marks.has(p.id))spans.get(r).push(p.id);
  }
  return {...graph,edges:indexEdges(folded.edges),marks,anchored,spans,calls,routeOrder:info.priority,
    stats:{passengerLinks:routed,estimatedLinks:fallback,estimatedRoutes:[...fallbackRoutes],equivalentCodes:[...families].filter(([a,b])=>a!==b).length}};
}

export function remapAnchors(graph,lookup){
  const anchors=new Set();
  for(const m of graph.marks.values()){
    m.node=lookup(m.node);
    for(const a of m.anchors){a.node=lookup(a.node);anchors.add(a.node);}
  }
  return anchors;
}
