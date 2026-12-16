const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const tail=/(?:\s*[-–(·]?\s*(?:arah\s+(?:barat|timur|utara|selatan)|(?:north|south|east|west)bound))\)?$/iu;
const basis=name=>name.normalize('NFKC').replace(tail,'').trim().replace(/\s+/g,' ').toLocaleLowerCase('id');
const mean=a=>a.reduce(([x,y],[u,v])=>[x+u/a.length,y+v/a.length],[0,0]);

// Presentation groups leave GTFS stop IDs and transfer rules unchanged.
// Two different parents can still be opposite platforms of the same named
// stop when both proximity and service overlap support that reading.
export function stationGroups(places){
  const parents=new Map(),names=new Map(),teams=new Map();
  const root=places.map(p=>p.id);
  const find=i=>{while(i!==root[i])i=root[i];return i;};
  const put=(m,k,p)=>{let g=m.get(k);if(!g)m.set(k,g=[]);g.push(p);};
  for(const p of places){
    if(p.parent)put(parents,p.parent,p);
    if(tail.test(p.name))put(names,basis(p.name),p);
    teams.set(p.id,[p.id]);
  }
  const unite=(a,b,limit)=>{
    const i=find(a.id),j=find(b.id);
    if(i===j)return;
    const left=teams.get(i),right=teams.get(j);
    if(left.some(x=>right.some(y=>distance(places[x].raw,places[y].raw)>limit)))return;
    const [l,h]=[Math.min(i,j),Math.max(i,j)];root[h]=l;
    teams.set(l,[...left,...right]);teams.delete(h);
  };
  for(const list of parents.values())for(let i=0;i<list.length;i++)for(let j=0;j<i;j++)unite(list[i],list[j],190);
  for(const list of names.values())for(let i=0;i<list.length;i++)for(let j=0;j<i;j++){
    const a=list[i],b=list[j];
    if(a.name.trim()===b.name.trim()||distance(a.raw,b.raw)>141||
       ![...a.carried].some(r=>b.carried.has(r)))continue;
    unite(a,b,151);
  }
  return [...teams.values()].filter(g=>g.length>1).map(members=>{
    members.sort((a,b)=>a-b);const rows=members.map(i=>places[i]),p=rows[0],otherDirections=new Set(rows.map(q=>q.name)).size>1;
    const directional=otherDirections&&rows.every(q=>tail.test(q.name)&&basis(q.name)===basis(p.name));
    return {members,name:directional?p.name.replace(tail,'').trim():p.name,directional};
  });
}

// A grid turn must not stretch opposite platforms into two separate
// destinations. Recenter inflated pairs on their GTFS footprint and smooth
// the adjustment only along their own short approaches.
export function fitPairedPlatforms(graph,places,groups,design,locked){
  const {vertices,marks,pinned,anchored}=graph,adj=new Map(),bound=new Map(),out=design.slice();
  for(const [id,m] of marks)for(const a of m.anchors){
    let rows=bound.get(a.node);if(!rows)bound.set(a.node,rows=[]);
    if(!rows.includes(id))rows.push(id);
  }
  for(const e of graph.edges)if(!e.estimate)for(const [u,v] of [[e.a,e.b],[e.b,e.a]]){
    let a=adj.get(u);if(!a)adj.set(u,a=[]);a.push(v);
  }
  let fitted=0;
  for(const g of groups){
    if(!g.directional)continue;
    const member=new Set(g.members),nodeSet=new Set(g.members.flatMap(i=>(marks.get(i)?.anchors||[]).map(a=>a.node)));
    const ids=[...nodeSet];if(ids.length<2||ids.length>8)continue;
    const sources=ids.map(n=>mean(bound.get(n).filter(i=>member.has(i)).map(i=>places[i].raw)));
    const ext=(values)=>Math.max(...values.flatMap((p,i)=>values.slice(i).map(q=>distance(p,q))));
    const width=ext(sources);
    if(width<8||width>158||ext(ids.map(n=>out[n]))<=width*1.36+22)continue;
    const center=mean(sources),shown=mean(ids.map(n=>out[n])),shift=[shown[0]-center[0],shown[1]-center[1]],
      m=Math.hypot(...shift),scale=Math.min(1,85/(m||1)),deltas=new Map();
    for(const [j,id] of ids.entries()){
      if(locked.has(id)||pinned.has(id)||bound.get(id).some(i=>!member.has(i)))continue;
      const q=sources[j].map((v,i)=>v+shift[i]*scale),old=out[id];
      if(distance(q,old)>178)continue;
      const delta=[q[0]-old[0],q[1]-old[1]];
      out[id]=q;deltas.set(id,delta);
    }
    if(!deltas.size)continue;
    for(const [u,delta] of deltas)for(const v of adj.get(u)||[]){
      if(locked.has(v)||pinned.has(v)||anchored.has(v)||nodeSet.has(v))continue;
      const w=Math.max(0,.64-distance(vertices[u],vertices[v])/260);
      if(w)out[v]=out[v].map((p,i)=>p+delta[i]*w);
    }
    fitted++;
  }
  return {positions:out,fitted};
}
