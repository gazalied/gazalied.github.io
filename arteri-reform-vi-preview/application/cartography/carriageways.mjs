import {edgeWriter,indexEdges,remapAnchors} from './passenger-graph.mjs';

const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const shared=(a,b)=>a.reduce((n,r)=>n+b.includes(r),0);
const tangent=(a,b)=>{const m=dist(a,b)||1;return [(b[0]-a[0])/m,(b[1]-a[1])/m];};
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const other=(e,x)=>e.a===x?e.b:e.a;

export function throughTrails(graph){
  const {vertices,edges}=graph,adj=new Map(),pair=new Map();
  const at=(e,x)=>e.i*2+Number(x===e.b);
  for(const e of edges)for(const x of [e.a,e.b]){
    let arms=adj.get(x);if(!arms)adj.set(x,arms=[]);
    arms.push(e);
  }
  for(const [x,arms] of adj){
    if(arms.length<2)continue;
    const choices=[],p=vertices[x],angles=arms.map(e=>tangent(p,vertices[other(e,x)]));
    for(let i=0;i<arms.length;i++)for(let j=i+1;j<arms.length;j++){
      const a=arms[i],b=arms[j],direc=-dot(angles[i],angles[j]),count=shared(a.routes,b.routes);
      if(count&&direc>(arms.length===2?-.90:.60)&&a.estimate===b.estimate){
        choices.push({a,b,cost:direc*7+Math.log1p(count)*2.3});
      }
    }
    choices.sort((a,b)=>b.cost-a.cost||a.a.i-b.a.i||a.b.i-b.b.i);
    for(const {a,b} of choices)if(!pair.has(at(a,x))&&!pair.has(at(b,x))){
      pair.set(at(a,x),b);pair.set(at(b,x),a);
    }
  }
  const seen=new Uint8Array(edges.length),out=[];
  const walk=(x,e)=>{
    const ids=[x],legs=[];
    while(e&&!seen[e.i]){
      seen[e.i]=1;legs.push(e);x=other(e,x);ids.push(x);e=pair.get(at(e,x));
    }
    out.push({ids,legs});
  };
  for(const e of edges)if(!seen[e.i]&&(!pair.has(at(e,e.a))||!pair.has(at(e,e.b))))walk(pair.has(at(e,e.a))?e.b:e.a,e);
  for(const e of edges)if(!seen[e.i])walk(e.a,e);
  return out;
}

// A sustained second trace with a common service is often the other side of
// a road. Join it to the same centreline, retaining its independent calls.
// Two nearby streets serving different routes never qualify by proximity alone.
export function unifyCarriageways(graph,step,audit=null){
  const {vertices}=graph,cell=Math.max(150,step*3),key=(x,y)=>x+':'+y;
  const trails=throughTrails(graph).filter(t=>!t.legs[0].estimate);
  for(const t of trails){
    t.lens=[0];let served=0;
    for(const [i,e] of t.legs.entries()){
      const m=dist(vertices[t.ids[i]],vertices[t.ids[i+1]]);
      t.lens.push(t.lens.at(-1)+m);served+=m*Math.log2(e.routes.length+1);
    }
    t.score=served;
  }
  trails.sort((a,b)=>b.score-a.score||a.ids[0]-b.ids[0]||a.legs[0].i-b.legs[0].i);
  const bins=new Map(),refs=new Map(),owners=new Set(),follow=id=>{while(refs.has(id))id=refs.get(id);return id;};
  const rewrites=new Map();let sharedMeters=0;
  for(const [track,t] of trails.entries()){
    const {ids,legs,lens}=t;if(lens.at(-1)<150)continue;
    const marks=new Array(ids.length),matched=[];
    const uses=ids.map((_,i)=>i>0&&i<legs.length?
      [...new Set([...legs[i-1].routes,...legs[i].routes])]:legs[Math.max(0,i-1)].routes);
    const vectors=ids.map((_,i)=>tangent(vertices[ids[Math.max(0,i-2)]],vertices[ids[Math.min(legs.length,i+2)]]));
    for(const [i,id] of ids.entries()){
      const a=vertices[id],x=Math.floor(a[0]/cell),y=Math.floor(a[1]/cell),prior=marks[i-1];
      let score=Infinity,win;
      for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++)for(const hit of bins.get(key(x+u,y+v))||[]){
        const common=shared(uses[i],hit.routes);
        if(!common)continue;
        const d=dot(vectors[i],hit.vector),sign=Math.sign(d);
        if(Math.abs(d)<.87)continue;
        const dx=a[0]-hit.p[0],dy=a[1]-hit.p[1],across=Math.abs(dx*hit.vector[1]-dy*hit.vector[0]);
        const ahead=Math.abs(dx*hit.vector[0]+dy*hit.vector[1]);
        const equal=common===uses[i].length&&common===hit.routes.length;
        const width=equal&&common>=3?145:common>=2?110:sign<0?92:60;
        if(across>width||ahead>Math.max(step*1.9,56))continue;
        if((refs.has(id)||owners.has(id))&&follow(id)!==hit.id)continue;
        const advance=prior?.track===hit.track?(hit.index-prior.index)*sign:-1;
        const cost=across**2+ahead**2*.48-(advance>=0&&advance<5?910:0)-(equal?350:0);
        if(cost<score){score=cost;win={...hit,sign,across,equal,common};}
      }
      marks[i]=win;
    }
    for(let i=0;i<marks.length;){
      const a=marks[i];if(!a){i++;continue;}
      let j=i+1,strong=Number(a.common>1||a.across<48);
      while(j<marks.length){
        const q=marks[j],prev=marks[j-1];
        if(!q||q.track!==a.track||q.sign!==a.sign||(q.index-prev.index)*a.sign<0||
          Math.abs(q.d-prev.d)>Math.max(step*4,100))break;
        strong+=q.common>1||q.across<48;j++;
      }
      const m=lens[j-1]-lens[i],coverage=Math.abs(marks[j-1].d-a.d);
      if(j-i>=5&&m>=Math.max(160,step*5)&&coverage>=m*.66&&coverage<=m*1.35&&
        (strong>=(j-i)*.59||m>520&&a.sign<0)){
        for(let k=i;k<j;k++){
          const hit=marks[k];matched[k]=hit;
          if(ids[k]!==hit.id)refs.set(ids[k],hit.id);
        }
        sharedMeters+=m;
      }
      i=j;
    }
    for(const [i,e] of legs.entries()){
      const a=matched[i],b=matched[i+1];
      if(!a||!b||a.track!==b.track||a.sign!==b.sign)continue;
      const via=trails[a.track].ids,n=Math.abs(b.index-a.index),path=[];
      for(let k=0;k<=n;k++)path.push(via[a.index+k*a.sign]);
      rewrites.set(e.i,path);
    }
    for(const [i,id] of ids.entries()){
      if(matched[i])continue;
      const p=vertices[id],k=key(Math.floor(p[0]/cell),Math.floor(p[1]/cell));
      let list=bins.get(k);if(!list)bins.set(k,list=[]);
      owners.add(id);
      list.push({track,index:i,d:lens[i],id,p,vector:vectors[i],routes:uses[i]});
    }
  }
  if(!refs.size)return graph;
  const out=edgeWriter();
  for(const e of graph.edges){
    const path=rewrites.get(e.i)||[e.a,e.b];
    const vertices=audit?path.map(follow):null;
    audit?.('carriageway-rewrite',{edge:e,vertices});
    for(let i=1;i<path.length;i++)out.add(follow(path[i-1]),follow(path[i]),e.routes,e.estimate);
  }
  return {...graph,edges:indexEdges(out.edges),anchored:remapAnchors(graph,follow),unifiedMeters:Math.round(sharedMeters)};
}

// Junction matching can leave a tail of the driving shape beyond the final
// boarding point. Remove it for that service only. A branch with a GTFS
// call, including a call only used by a variant, cannot be removed.
export function pruneUnservedEnds(graph){
  const nets=new Map(),calls=new Map(),dropped=new Map();
  for(const {anchors} of graph.marks.values())for(const {node,r} of anchors){
    let set=calls.get(r);if(!set)calls.set(r,set=new Set());set.add(node);
  }
  for(const e of graph.edges)for(const r of e.routes){
    let net=nets.get(r);if(!net)nets.set(r,net=new Map());
    for(const u of [e.a,e.b]){
      let edges=net.get(u);if(!edges)net.set(u,edges=new Set());
      edges.add(e);
    }
  }
  for(const [r,net] of nets){
    const live=calls.get(r);if(!live?.size)continue;
    const leaves=[...net].filter(([u,e])=>e.size===1&&!live.has(u)).map(([u])=>u);
    for(let i=0;i<leaves.length;i++){
      const u=leaves[i],edges=net.get(u);
      if(edges.size!==1||live.has(u))continue;
      const e=edges.values().next().value,v=other(e,u),next=net.get(v);
      if(next.size===1)continue; // Keep a standalone source segment.
      edges.delete(e);next.delete(e);
      if(next.size===1&&!live.has(v))leaves.push(v);
      let routes=dropped.get(e.i);if(!routes)dropped.set(e.i,routes=new Set());
      routes.add(r);
    }
  }
  if(!dropped.size)return graph;
  const out=edgeWriter();
  for(const e of graph.edges){
    const routes=e.routes.filter(r=>!dropped.get(e.i)?.has(r));
    if(routes.length)out.add(e.a,e.b,routes,e.estimate);
  }
  return {...graph,edges:indexEdges(out.edges),unservedEnds:dropped.size};
}
