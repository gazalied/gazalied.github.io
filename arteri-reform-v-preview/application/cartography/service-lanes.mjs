// Geometry proves that services share a corridor. Calling at the same
// boarding points, in the same order, proves that they can share a stroke.
const same=(a,b)=>a.size===b.size&&[...a].every(x=>b.has(x));
const intersect=(a,b)=>[...a].filter(x=>b.has(x));
const norm=s=>(s||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const key=(a,b)=>JSON.stringify([a,b]);

function category(route){
  const n=Number(route?.type),mode=(!route?.type||n===3||n===11||n>=700&&n<900)?'bus':String(n);
  const desc=norm(route?.service);
  return [mode,desc&&desc.length<=42&&!/[.!?\n]/.test(desc)?desc:''];
}
const comparable=([mode,a],[other,b])=>mode===other&&(!a||!b||a===b);
const dedicated=([mode,description])=>mode==='bus'&&/^(brt|bus rapid transit)$/.test(description);

// Only actual shared alignments are passed here. A BRT platform lane is a
// different facility from a street bus; route codes and colours are not geometry.
function compactGroups(road,types,sharedPlatforms){
  const lanes=new Map();
  for(const id of road.routes){
    const [mode]=types.get(id);
    const brt=dedicated(types.get(id))||sharedPlatforms?.has(id);
    const k=road.estimate?id:mode+(brt?'|dedicated':'');
    if(!lanes.has(k))lanes.set(k,[]);
    lanes.get(k).push(id);
  }
  return [...lanes.values()];
}

function sharedPlatformRuns(roads,boarding,types){
  const out=roads.map(()=>new Set()),nets=new Map(),rapid=r=>dedicated(types.get(r));
  for(const [i,c] of roads.entries()){
    if(c.estimate||!c.routes.some(rapid))continue;
    for(const r of c.routes){
      if(rapid(r)||types.get(r)[0]!=='bus')continue;
      let net=nets.get(r);if(!net)nets.set(r,net=new Map());
      for(const [a,b] of [[c.a,c.b],[c.b,c.a]]){
        let adj=net.get(a);if(!adj)net.set(a,adj=[]);adj.push([b,i,c.meters]);
      }
    }
  }
  for(const [r,net] of nets){
    const shared=new Set(),separate=new Set();
    for(const u of net.keys()){
      const at=boarding.get(u),actual=at?.get(r);
      if(!actual?.size)continue;
      const same=[...at].some(([id,platforms])=>rapid(id)&&[...actual].some(key=>platforms.has(key)));
      (same?shared:separate).add(u);
    }
    // A feeder can use a dedicated platform over part of its run. Carry
    // that evidence only along the shared road, up to its next curb stop.
    const queue=[...shared].map(u=>[u,0]),seen=new Map(queue);
    for(let j=0;j<queue.length;j++){
      const [u,d]=queue[j];if(d!==seen.get(u)||separate.has(u))continue;
      for(const [v,i,m] of net.get(u)||[]){
        if(d+m>1480||separate.has(v))continue;
        out[i].add(r);
        if(d+m>=(seen.get(v)??Infinity))continue;
        seen.set(v,d+m);queue.push([v,d+m]);
      }
    }
  }
  return out;
}
function passingSignatures(patterns,boards){
  const calls=new Set();
  for(const p of patterns){
    const seq=[];let last='';
    for(const [i,id] of p.stops.entries()){
      if(!boards.has(id))continue;
      const permission=p.access?.[i]||'00',hit=key(id,permission);
      if(hit!==last)seq.push(hit);
      last=hit;
    }
    if(seq.length>1)calls.add(JSON.stringify(seq));
  }
  return calls;
}

export function classifyLanes(roads,stops,feed,paths=null){
  const boarding=new Map(),pairs=new Map(),patterns=new Map(),routes=new Map(feed.routes.map(r=>[r.id,category(r)]));
  const routeForms=new Map(),detailed=roads.map(()=>new Map());
  for(const p of feed.patterns){
    if(!patterns.has(p.route))patterns.set(p.route,[]);
    patterns.get(p.route).push(p);
    if(!routeForms.has(p.route))routeForms.set(p.route,new Set());
    routeForms.get(p.route).add(JSON.stringify(p.stops.map((s,i)=>[s,p.access?.[i]||'00'])));
  }
  for(const s of stops)for(const point of s.stations){
    if(!boarding.has(point.node))boarding.set(point.node,new Map());
    const at=boarding.get(point.node);
    for(const r of point.routes){
      if(!at.has(r))at.set(r,new Set());
      for(const id of s.stopIds)at.get(r).add(id);
    }
  }
  const add=(map,i,a,b)=>{if(!map[i].has(a))map[i].set(a,new Set());map[i].get(a).add(b);};
  const pairKey=new Map(feed.routes.map((r,i)=>[r.id,i]));
  for(const [i,c] of roads.entries()){
    if(c.estimate||c.routes.length<2)continue;
    for(let n=0;n<c.routes.length;n++)for(let m=n+1;m<c.routes.length;m++){
      const a=c.routes[n],b=c.routes[m];
      if(!comparable(routes.get(a),routes.get(b)))continue;
      const id=key(pairKey.get(a),pairKey.get(b));
      if(!pairs.has(id))pairs.set(id,{a,b,edges:[]});
      pairs.get(id).edges.push(i);
    }
  }
  const empty=new Set();
  for(const {a,b,edges} of pairs.values()){
    const neighbors=new Map(),seen=new Set();
    for(const i of edges)for(const v of [roads[i].a,roads[i].b]){
      if(!neighbors.has(v))neighbors.set(v,[]);
      neighbors.get(v).push(i);
    }
    const wholeMatch=same(routeForms.get(a)||empty,routeForms.get(b)||empty)&&(routeForms.get(a)?.size||0)>0;
    for(const start of edges){
      if(seen.has(start))continue;
      const run=[start],nodes=new Set(),pass=new Set();
      let meters=0,equivalent=true;
      seen.add(start);
      for(let j=0;j<run.length;j++){
        const {a:u,b:v,meters:length}=roads[run[j]];
        meters+=length;
        for(const x of [u,v]){
          if(nodes.has(x))continue;
          nodes.add(x);
          const at=boarding.get(x),left=at?.get(a)||empty,right=at?.get(b)||empty;
          if(!same(left,right))equivalent=false;
          for(const id of intersect(left,right))pass.add(id);
          for(const i of neighbors.get(x))if(!seen.has(i)){seen.add(i);run.push(i);}
        }
      }
      // Do not share a stroke inferred from an isolated short touch.
      if(!equivalent||meters<75)continue;
      const ahead=passingSignatures(patterns.get(a)||[],pass),behind=passingSignatures(patterns.get(b)||[],pass);
      if(!same(ahead,behind))continue;
      const splitOnDetail=!wholeMatch&&!ahead.size;
      if(!splitOnDetail)for(const i of run)add(detailed,i,a,b);
    }
  }
  const group=(r,adj)=>{
    const out=[];
    for(const id of r){
      const g=out.find(ids=>ids.every(a=>adj.get(a)?.has(id)));
      if(g)g.push(id);else out.push([id]);
    }
    return out;
  };
  const platforms=sharedPlatformRuns(roads,boarding,routes);
  const result=roads.map((r,i)=>({compact:compactGroups(r,routes,platforms[i]),detailed:group(r.routes,detailed[i])}));
  if(paths)directionalPlatforms(roads,stops,result,boarding,routes,platforms,feed.patterns,paths);
  return result;
}

// A street service can share the geographic centreline of a BRT corridor
// but use separate boarding places in each direction. Display side lanes
// only when the trip walks and distinct one-way calls support both sides.
function directionalPlatforms(roads,stops,lanes,boarding,types,platforms,patterns,paths){
  const matches=new Map(),used=new Map(),hints=new Map();
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
  for(const [i,c] of roads.entries()){
    if(c.estimate||lanes[i].compact.length!==2)continue;
    const main=id=>dedicated(types.get(id))||platforms[i].has(id);
    if(!c.routes.every(r=>types.get(r)[0]==='bus')||!c.routes.some(main))continue;
    const ids=c.routes.filter(id=>!main(id));if(!ids.length)continue;
    used.set(i,new Map());
    for(const r of ids){
      let net=matches.get(r);if(!net)matches.set(r,net=new Map());
      for(const n of [c.a,c.b]){let row=net.get(n);if(!row)net.set(n,row=[]);row.push(i);}
    }
  }
  for(const p of patterns)if(matches.has(p.route))for(const signed of paths[p.key]||[]){
    const m=used.get(Math.abs(signed)-1);if(m)m.set(p.route,(m.get(p.route)||0)|(signed>0?1:2));
  }
  for(const stop of stops)for(const node of stop.stations)for(const [r,vectors] of stop.bearings||[]){
    if(!matches.get(r)?.has(node.node)||!node.routes.includes(r)||!vectors?.length)continue;
    const v=vectors[0];if(vectors.some(q=>dot(v,q)<.10))continue;
    const at=boarding.get(node.node),ids=new Set(stop.stopIds);
    if([...at].some(([id,board])=>dedicated(types.get(id))&&[...board].some(d=>ids.has(d))))continue;
    let stations=hints.get(r);if(!stations)hints.set(r,stations=new Map());
    let heads=stations.get(node.node);if(!heads)stations.set(node.node,heads=[]);heads.push(v);
  }
  for(const [route,net] of matches){
    if(!hints.has(route))continue;
    const signs=new Map(),possible=hints.get(route);
    for(const [node,vectors] of possible)for(const v of vectors)for(const reverse of [false,true]){
      const reached=new Map([[node,0]]),queue=[[node,0,v]];
      for(let j=0;j<queue.length;j++){
        const [u,walk,axis]=queue[j];if(walk>reached.get(u))continue;
        for(const i of net.get(u)||[]){
          const c=roads[i],out=u===c.a,points=c.points;
          const a=out?points[0]:points.at(-1),b=out?points[1]:points.at(-2);
          const v=[b[0]-a[0],b[1]-a[1]],m=Math.hypot(...v);if(!m)continue;
          const dir=v.map(t=>t/m),sign=(out!==reverse)?1:2;
          if(dot(dir,axis)*(reverse?-1:1)<.38||!(used.get(i).get(route)&sign)||walk>1380)continue;
          signs.set(i,(signs.get(i)||0)|sign);
          const next=out?c.b:c.a,dist=walk+c.meters;
          if(dist>=Math.min(1380,reached.get(next)??Infinity))continue;
          const t=out?points.at(-1):points[0],q=out?points.at(-2):points[1],end=[t[0]-q[0],t[1]-q[1]],d=Math.hypot(...end)||1;
          queue.push([next,dist,end.map(n=>(reverse?-n:n)/d)]);reached.set(next,dist);
        }
      }
    }
    for(const [i,bits] of signs){
      if(bits!==3)continue;
      const c=roads[i],side=lanes[i].side??={main:c.routes.filter(r=>dedicated(types.get(r))||platforms[i].has(r)),forward:[],reverse:[]};
      for(const r of c.routes)if(!side.main.includes(r)){
        const f=used.get(i).get(r)||0;
        if(f&1&&!side.forward.includes(r))side.forward.push(r);
        if(f&2&&!side.reverse.includes(r))side.reverse.push(r);
      }
      if(!c.routes.every(r=>side.main.includes(r)||side.forward.includes(r)||side.reverse.includes(r)))delete lanes[i].side;
    }
  }
}
