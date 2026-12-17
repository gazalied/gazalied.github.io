// Cartographic trunk layout. Source graph vertices are evidence, not drawing
// constraints: only pattern-backed movement pairs can continue a trunk.
// Every source edge remains addressable for selection and passenger inspection.
const E=1e-8;
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]], add=(a,b,t=1)=>[a[0]+b[0]*t,a[1]+b[1]*t];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1],cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const len=a=>Math.hypot(...a),dist=(a,b)=>len(sub(a,b)),unit=a=>len(a)>E?a.map(x=>x/len(a)):[1,0];
const normal=a=>[-a[1],a[0]],mix=(a,b,t)=>add(a,sub(b,a),t),clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const edge=a=>Math.abs(a)-1,arm=(arc,end)=>2*edge(arc)+(arc>0?end:1-end);
const pair=(a,b)=>a<b?a+':'+b:b+':'+a;
const reverse=a=>a.slice().reverse();
function cumulative(points){const out=[0];for(let i=1;i<points.length;i++)out.push(out.at(-1)+dist(points[i],points[i-1]));return out;}
function unique(points){return points.filter((p,i)=>!i||dist(p,points[i-1])>E);}
function bounds(points){return points.reduce(([l,t,r,b],p)=>[Math.min(l,p[0]),Math.min(t,p[1]),Math.max(r,p[0]),Math.max(b,p[1])],[Infinity,Infinity,-Infinity,-Infinity]);}
function sample(points,d,t){
  let lo=1,hi=d.length-1;while(lo<hi){const m=(lo+hi)>>1;if(d[m]<t)lo=m+1;else hi=m;}
  return mix(points[lo-1],points[lo],clamp((t-d[lo-1])/Math.max(E,d[lo]-d[lo-1]),0,1));
}
function tangent(points,d,t){const delta=Math.min(.06,d.at(-1)*.01);return unit(sub(sample(points,d,t+delta),sample(points,d,t-delta)));}

function certifiedGraph(layout){
  const roads=layout.corridors,services=roads.map(()=>new Set()),movements=new Map(),incident=new Map(),anchors=new Map(),visits=new Map();
  for(const [key,walk] of Object.entries(layout.patternPaths)){
    const route=layout.patternRoutes[key];
    for(let k=0;k<walk.length;k++){
      const a=walk[k],r=roads[edge(a)];if(!r?.routes.includes(route))throw Error('Unsupported semantic arc '+key);
      services[edge(a)].add(route);
      if(k){
        const from=walk[k-1],q=roads[edge(from)],x=from>0?q.b:q.a,y=a>0?r.a:r.b;
        if(x!==y)throw Error('Discontinuous semantic walk '+key);
        const p=arm(from,1),n=arm(a,0),id=pair(p,n);
        if(!movements.has(id))movements.set(id,{a:Math.min(p,n),b:Math.max(p,n),routes:new Map()});
        const byRoute=movements.get(id).routes;
        if(!byRoute.has(route))byRoute.set(route,[]);
        byRoute.get(route).push({key,from,to:a,occurrence:k});
      }
    }
  }
  for(const [i,r] of roads.entries())if(services[i].size){
    for(const [end,node] of [r.a,r.b].entries()){
      if(!incident.has(node))incident.set(node,[]);
      incident.get(node).push(2*i+end);anchors.set(node,r.points[end?r.points.length-1:0]);
    }
  }
  const axis=a=>{
    const points=a%2?reverse(roads[a>>1].points):roads[a>>1].points;
    let p=points.at(-1);for(let i=1;i<points.length;i++)if(dist(points[0],points[i])>.4){p=points[i];break;}
    return unit(sub(p,points[0]));
  };
  const axes=new Map([...incident.values()].flat().map(a=>[a,axis(a)]));
  return {roads,services,movements,incident,anchors,axes};
}

// Maximum-weight disjoint pairing at every node. Unlike membership runs,
// an important continuing movement can cross a boarding or branch event.
function trunksOf(g){
  const next=new Map(),used=new Set(),trunks=[],sourceToTrunk=[];
  for(const arms of g.incident.values()){
    const choices=[];
    for(let i=0;i<arms.length;i++)for(let j=i+1;j<arms.length;j++){
      const a=arms[i],b=arms[j],m=g.movements.get(pair(a,b));if(!m||a>>1===b>>1)continue;
      const opposition=-dot(g.axes.get(a),g.axes.get(b));
      if(arms.length>2&&opposition<-.42)continue;
      const common=m.routes.size,ratio=common/Math.max(g.services[a>>1].size,g.services[b>>1].size);
      choices.push({a,b,score:common*(2.8+2.4*opposition)+ratio});
    }
    choices.sort((a,b)=>b.score-a.score||a.a-b.a||a.b-b.b);
    for(const {a,b} of choices)if(!next.has(a)&&!next.has(b)){next.set(a,b);next.set(b,a);}
  }
  function walk(start){
    const pieces=[],points=[],nodes=[],indices=[],set=new Set();
    let a=start;
    while(!used.has(a>>1)){
      const i=a>>1,r=g.roads[i],end=a%2,line=end?reverse(r.points):r.points;
      used.add(i);if(!pieces.length){nodes.push(end?r.b:r.a);indices.push(0);}
      for(const p of line)if(!points.length||dist(p,points.at(-1))>E)points.push(p);
      if(points.length===indices.at(-1)+1)points.push(line.at(-1));
      pieces.push({i,end});nodes.push(end?r.a:r.b);indices.push(points.length-1);
      for(const id of g.services[i])set.add(id);
      a=next.get(a^1);if(a==null)break;
    }
    if(points.length<2)return;
    const id=trunks.length,d=cumulative(points),distance=d.at(-1);
    const strength=pieces.reduce((sum,p,i)=>sum+g.services[p.i].size*(d[indices[i+1]]-d[indices[i]]),0)/Math.max(E,distance);
    const trunk={id,pieces,points,nodes,indices,d,distance,strength,routes:[...set].sort(),order:[...set].sort()};
    trunks.push(trunk);pieces.forEach((p,i)=>sourceToTrunk[p.i]={id,index:i,end:p.end});
  }
  for(const arms of g.incident.values())for(const a of arms)if(!used.has(a>>1)&&!next.has(a))walk(a);
  for(const arms of g.incident.values())for(const a of arms)if(!used.has(a>>1))walk(a);
  return {trunks,sourceToTrunk,next};
}

// Directional simplification permits a large deviation for an event-sparse
// long alignment. A shortcut cannot pass source samples in reverse order.
function generalize(points,style,strength){
  if(points.length<=2)return unique(points);
  const d=cumulative(points),total=d.at(-1),keep=new Set([0,points.length-1]),stack=[[0,points.length-1]];
  while(stack.length){
    const [i,j]=stack.pop(),a=points[i],b=points[j],v=sub(b,a),span=len(v),axis=unit(v);
    if(j<=i+1)continue;
    const travel=d[j]-d[i];
    const tolerance=Math.max(.65,Math.min(12,travel*(strength>=4?.12:.12)))*style.design.layout.density;
    let worst=-1,at=-1,previous=0;
    for(let k=i+1;k<j;k++){
      const p=sub(points[k],a),along=dot(p,axis);
      const error=Math.max(Math.abs(cross(p,axis)),Math.max(0,previous-along)*1.5,Math.max(0,-along,along-span));
      if(error>worst){at=k;worst=error;}
      previous=Math.max(previous,along);
    }
    if((worst>tolerance||span<travel*.43)&&at>i&&at<j){
      keep.add(at);stack.push([i,at],[at,j]);
    }
  }
  return unique(points.filter((_,i)=>keep.has(i)));
}

// Shared rounded spine. All lanes are evaluated against the same curve
// normals. No per-lane radius clipping or compression.
function rounded(points,half,style){
  points=unique(points);if(points.length<2)return points;
  const out=[points[0]];
  for(let i=1;i<points.length-1;i++){
    const a=points[i-1],b=points[i],c=points[i+1],u=unit(sub(b,a)),v=unit(sub(c,b));
    const turn=Math.atan2(cross(u,v),dot(u,v)),f=Math.tan(Math.abs(turn)/2);
    if(Math.abs(turn)<.025||!Number.isFinite(f)){out.push(b);continue;}
    const wanted=half+style.cornerRadius,radius=Math.min(wanted,Math.min(dist(a,b),dist(b,c))*.45/Math.max(f,E));
    if(radius<half+style.stroke*.5){out.push(b);continue;}
    const sign=Math.sign(turn),start=add(b,u,-radius*f),center=add(start,normal(u),sign*radius);
    const n=Math.ceil(Math.abs(turn)/.13),theta=Math.atan2(u[1],u[0]);
    for(let j=0;j<=n;j++){const t=theta+turn*j/n;out.push(add(center,normal([Math.cos(t),Math.sin(t)]),-sign*radius));}
  }
  out.push(points.at(-1));return unique(out);
}

// Reserve space using a continuous local pressure field and interacting
// junction constraints. No final point is snapped to the evidence lattice.
function expandGeometry(g,trunks,style,stops){
  const regions=new Map();
  const stationNodes=new Set((stops??[]).flatMap(s=>s.stations.map(a=>a.node)));
  for(const [node,arms] of g.incident){
    const half=arms.map(a=>(g.services[a>>1].size-1)*style.pitch/2+(style.stroke+style.casing)/2);
    const demand=arms.length>2?Math.max(...half)*1.08+style.clearance+Math.min(.9,half.reduce((n,h)=>n+h,0)*.09)+(stationNodes.has(node)?.12:0):0;
    regions.set(node,demand);
    if(!demand)continue;

  }
  const cells=new Map(),binSize=7;
  for(const [id,radius] of regions)if(radius>.34){
    const p=g.anchors.get(id),x=Math.floor(p[0]/binSize),y=Math.floor(p[1]/binSize),key=x+':'+y;
    let c=cells.get(key);if(!c)cells.set(key,c={p:[0,0],weight:0,max:0});
    c.p=add(c.p,p,radius);c.weight+=radius;c.max=Math.max(c.max,radius);
  }
  for(const c of cells.values())c.p=c.p.map(v=>v/c.weight);
  const project=p=>{
    const x=Math.floor(p[0]/binSize),y=Math.floor(p[1]/binSize);let q=p.slice();
    for(let i=x-2;i<=x+2;i++)for(let j=y-2;j<=y+2;j++){
      const c=cells.get(i+':'+j);if(!c)continue;
      const v=sub(p,c.p),r=len(v),span=10+Math.min(5,c.max*2);
      if(r>span*2)continue;
      const gain=Math.min(.55,c.max*.30)*Math.exp(-dot(v,v)/(span*span));
      q=add(q,v,gain);
    }
    return q;
  };
  // Project actual junction-to-junction spacing constraints together.
  // Only structurally interacting endpoints take part; boarding samples
  // along an ordinary run do not become spring nodes.
  const positions=new Map([...g.anchors].map(([id,p])=>[id,project(p)]));
  const targets=new Map([...positions].map(([id,p])=>[id,p.slice()]));
  const links=[];
  for(const [i,e] of g.roads.entries()){
    if(!g.services[i].size)continue;
    const a=regions.get(e.a)??0,b=regions.get(e.b)??0;
    if(a<=0||b<=0)continue;
    links.push({a:e.a,b:e.b,min:a+b+style.clearance+style.pitch});
  }
  function separate(a,b,min,weight){
    const p=positions.get(a),q=positions.get(b),d=dist(p,q);
    if(d>=min||d<E)return;
    const v=unit(sub(q,p)),delta=(min-d)*weight;
    positions.set(a,add(p,v,-delta));positions.set(b,add(q,v,delta));
  }
  const meaningful=[...regions].filter(([,r])=>r>0);
  for(let iter=0;iter<14;iter++){
    for(const {a,b,min} of links)separate(a,b,min,.48);
    const spatial=new Map(),boxSize=3;
    for(const [a,r] of meaningful){
      const p=positions.get(a),x=Math.floor(p[0]/boxSize),y=Math.floor(p[1]/boxSize);
      for(let i=x-1;i<=x+1;i++)for(let j=y-1;j<=y+1;j++)for(const [b,s] of spatial.get(i+':'+j)??[])separate(a,b,r+s+style.clearance,.26);
      const key=x+':'+y;if(!spatial.has(key))spatial.set(key,[]);spatial.get(key).push([a,r]);
    }
    if(iter<10)for(const [id] of meaningful)positions.set(id,mix(positions.get(id),targets.get(id),.055));
  }
  for(const t of trunks){
    const transformed=t.points.map(project);
    for(let i=0;i<t.pieces.length;i++){
      const a=t.nodes[i],b=t.nodes[i+1],lo=t.indices[i],hi=t.indices[i+1],u=sub(positions.get(a),targets.get(a)),v=sub(positions.get(b),targets.get(b));
      const span=Math.max(E,t.d[hi]-t.d[lo]);
      for(let j=lo;j<=hi;j++){const f=clamp((t.d[j]-t.d[lo])/span,0,1);transformed[j]=add(project(t.points[j]),mix(u,v,f));}
    }
    t.points=transformed;t.d=cumulative(t.points);t.distance=t.d.at(-1);
  }
  return regions;
}

function layoutTrunks(g,trunks,style,sourceToTrunk){
  const fixed=new Map(),coupled=new Set();
  for(const m of g.movements.values())if(sourceToTrunk[m.a>>1]?.id!==sourceToTrunk[m.b>>1]?.id)coupled.add(m.a%2?g.roads[m.a>>1].b:g.roads[m.a>>1].a);
  for(const t of trunks){
    t.priority=t.strength**1.15*Math.max(1,t.distance)**.75;
    t.half=Math.max(...t.pieces.map(p=>(g.services[p.i].size-1)*style.pitch/2+style.stroke/2));
  }
  const sorted=trunks.slice().sort((a,b)=>b.priority-a.priority||a.id-b.id);
  for(const t of sorted){
    const sections=[0];
    for(let i=1;i<t.nodes.length-1;i++)if(coupled.has(t.nodes[i])&&fixed.has(t.nodes[i]))sections.push(i);
    sections.push(t.nodes.length-1);
    const whole=[],at=[0];let total=0;
    for(let q=1;q<sections.length;q++){
      const first=sections[q-1],last=sections[q],lo=t.indices[first],hi=t.indices[last];
      const p=t.points.slice(lo,hi+1),d=cumulative(p),l=d.at(-1);
      if(p.length<2||l<E){for(let i=first+1;i<=last;i++)at[i]=total;continue;}
      const start=(coupled.has(t.nodes[first])?fixed.get(t.nodes[first]):null)??p[0],end=(coupled.has(t.nodes[last])?fixed.get(t.nodes[last]):null)??p.at(-1);
      const u=sub(start,p[0]),v=sub(end,p.at(-1));
      const displaced=p.map((x,i)=>add(add(x,u,1-d[i]/l),v,d[i]/l));
      let simple=generalize(displaced,style,t.strength);
      if(simple.length<2)simple=[start,end];
      // If nearby locked points force a loop, retain a middle anchor.
      if(dist(start,end)<E&&l>.01&&simple.length<3)simple=[start,displaced[displaced.length>>1],end];
      const curve=rounded(simple,t.half,style),cd=cumulative(curve),span=cd.at(-1);
      if(curve.length<2||span<E){for(let i=first+1;i<=last;i++)at[i]=total;continue;}
      for(let i=first+1;i<=last;i++)at[i]=total+span*d[t.indices[i]-lo]/l;
      for(const point of curve)if(!whole.length||dist(point,whole.at(-1))>E)whole.push(point);
      total+=span;
    }
    if(whole.length<2){whole.push(...unique(t.points));for(let i=0;i<t.indices.length;i++)at[i]=t.d[t.indices[i]];}
    if(whole.length<2)whole.push(add(whole[0]??[0,0],[.0001,0]));
    t.spine=whole;t.measure=cumulative(whole);t.at=at;
    for(let i=0;i<t.nodes.length;i++)if(!fixed.has(t.nodes[i]))fixed.set(t.nodes[i],sample(whole,t.measure,at[i]??0));
  }
  return fixed;
}

function orderTrunks(g,trunks,sourceToTrunk){
  for(let sweep=0;sweep<5;sweep++)for(const t of sweep%2?reverse(trunks):trunks){
    if(t.order.length<2)continue;
    const scores=new Map(t.order.map(r=>[r,{sum:0,n:0}]));
    for(const [i,p] of t.pieces.entries()){
      for(const end of [0,1]){
        const a=2*p.i+(end^p.end),node=t.nodes[i+end],axis=g.axes.get(a);
        for(const b of g.incident.get(node)??[]){
          if(a===b)continue;
          const other=sourceToTrunk[b>>1],m=g.movements.get(pair(a,b));
          if(!m||!other||other.id===t.id)continue;
          const target=trunks[other.id],bend=cross(axis,g.axes.get(b))*(end?-1:1);
          const orientation=-((end?-1:1)*((b%2)^other.end?-1:1));
          for(const r of m.routes.keys()){
            const x=scores.get(r);if(!x)continue;
            const idx=target.order.indexOf(r),rank=target.order.length>1?(idx/(target.order.length-1)-.5)*orientation:0;
            x.sum+=bend*1.5+rank*.7;x.n++;
          }
        }
      }
    }
    const previous=new Map(t.order.map((r,i)=>[r,i]));
    const score=r=>{const x=scores.get(r);return x.n?x.sum/x.n:(previous.get(r)/(t.order.length-1)-.5)*.20;};
    t.order.sort((a,b)=>score(a)-score(b)||previous.get(a)-previous.get(b));
  }
}

function offsets(order,members,pitch){
  const ids=order.filter(r=>members.has(r));
  return new Map(ids.map((r,i)=>[r,(i-(ids.length-1)/2)*pitch]));
}
function connector(a,b,u,v){
  const span=dist(a,b),h=span*.38,c=add(a,u,h),d=add(b,v,-h);
  return Array.from({length:9},(_,i)=>{const t=i/8,s=1-t;return [0,1].map(k=>s*s*s*a[k]+3*s*s*t*c[k]+3*s*t*t*d[k]+t*t*t*b[k]);});
}
export function resolveSemanticScene(layout,style,stops=[]){
  const g=certifiedGraph(layout),{trunks,sourceToTrunk,next}=trunksOf(g);
  orderTrunks(g,trunks,sourceToTrunk);
  const regions=expandGeometry(g,trunks,style,stops);
  const fixed=layoutTrunks(g,trunks,style,sourceToTrunk);
  const lanes=[],joins=[],centers=[],nodeMarks=new Map(),ports=new Map(),orders=[];let constrainedPorts=0;
  const mark=(node,route,p,center,bank)=>{if(!nodeMarks.has(node))nodeMarks.set(node,new Map());if(!nodeMarks.get(node).has(route))nodeMarks.get(node).set(route,p); if(!nodeMarks.get(node).areaCenters)nodeMarks.get(node).areaCenters=new Map(); if(!nodeMarks.get(node).areaCenters.has(route))nodeMarks.get(node).areaCenters.set(route,center);if(!nodeMarks.get(node).banks)nodeMarks.get(node).banks=new Map();if(!nodeMarks.get(node).banks.has(route))nodeMarks.get(node).banks.set(route,bank);};
  for(const t of trunks){
    const local=t.nodes.map((_,i)=>offsets(t.order,new Set([...(i?g.services[t.pieces[i-1].i]:[]),...(i<t.pieces.length?g.services[t.pieces[i].i]:[])]),style.pitch));
    const d=t.measure;
    for(const [i,p] of t.pieces.entries()){
      const startAt=t.at[i]??0,endAt=t.at[i+1]??startAt;
      const distance=endAt-startAt;
      if(distance*.43+E<(regions.get(t.nodes[i])??0)||distance*.43+E<(regions.get(t.nodes[i+1])??0))constrainedPorts++;
      const lo=startAt+Math.min(distance*.43,regions.get(t.nodes[i])??0),hi=endAt-Math.min(distance*.43,regions.get(t.nodes[i+1])??0);
      // Retain the original edge index in every path. Source-level selection
      // and repeated pattern occurrences do not depend on new trunk IDs.
      const spans=[lo,...d.filter(v=>v>lo+E&&v<hi-E),hi];
      const count=Math.min(16,Math.max(1,Math.ceil((hi-lo)/.22)));
      for(let j=1;j<count;j++)spans.push(lo+(hi-lo)*j/count);
      spans.sort((a,b)=>a-b);
      const samples=spans.filter((v,j)=>!j||v-spans[j-1]>E);
      if(samples.length<2)samples.push(lo+E);
      const frames=samples.map(v=>({p:sample(t.spine,d,v),n:normal(tangent(t.spine,d,v))}));
      let center=frames.map(f=>f.p);if(p.end)center=reverse(center);
      centers[p.i]=center;
      for(const route of g.services[p.i]){
        const a=local[i].get(route),b=local[i+1].get(route);
        let path=frames.map((f,j)=>{const u=clamp((samples[j]-lo)/Math.max(E,hi-lo),0,1),e=u*u*(3-2*u);return add(f.p,f.n,a+(b-a)*e);});
        const start=path[0],end=path.at(-1);
        mark(t.nodes[i],route,start,frames[0].p,local[i].size);mark(t.nodes[i+1],route,end,frames.at(-1).p,local[i+1].size);
        const u=tangent(t.spine,d,lo),v=tangent(t.spine,d,hi);
        ports.set(2*p.i+p.end+':'+route,{p:start,out:u,level:t.strength>=5?2:t.strength>=2?1:0,trunk:t.id,at:lo,offset:a,center:frames[0].p,bank:local[i].size});
        ports.set(2*p.i+(p.end^1)+':'+route,{p:end,out:v.map(x=>-x),level:t.strength>=5?2:t.strength>=2?1:0,trunk:t.id,at:hi,offset:b,center:frames.at(-1).p,bank:local[i+1].size});
        if(p.end)path=reverse(path);
        if(dist(path[0],path.at(-1))<E&&path.every(q=>dist(q,path[0])<E))path=[path[0],add(path[0],[E*10,0])];
        lanes.push({id:p.i+':'+route,segment:p.i,sourceEdges:[p.i],centerPoints:center,bankStart:local[i+p.end].size,bankEnd:local[i+1-p.end].size,bank:Math.max(local[i].size,local[i+1].size),trunk:t.id,level:t.strength>=5?2:t.strength>=2?1:0,route,points:path,box:bounds(path),estimate:!!g.roads[p.i].estimate});
      }
    }
    orders.push({order:t.order,pieces:t.pieces.map(p=>({index:p.i,end:p.end})),radii:[],half:t.half});
  }
  for(const m of g.movements.values())for(const [route,patterns] of m.routes){
    const a=ports.get(m.a+':'+route),b=ports.get(m.b+':'+route);
    if(!a||!b||dist(a.p,b.p)<E)continue;
    let points;
    // Through movements belong to one shared spine. This handles a wide
    // turning bank as a coherent object rather than independent cubics.
    if(a.trunk===b.trunk&&next.get(m.a)===m.b){
      const t=trunks[a.trunk],from=a.at,to=b.at,d=t.measure,params=[from,...d.filter(x=>x>Math.min(from,to)&&x<Math.max(from,to)),to];
      params.sort((x,y)=>(to>=from?1:-1)*(x-y));
      points=params.map(v=>{const f=clamp((v-from)/(to-from||1),0,1);return add(sample(t.spine,d,v),normal(tangent(t.spine,d,v)),a.offset+(b.offset-a.offset)*f);});
      points[0]=a.p;points[points.length-1]=b.p;
    }else points=connector(a.p,b.p,a.out.map(x=>-x),b.out);
    const centerPoints=points.map((p,i)=>{
      const v=i/(points.length-1),e=v*v*(3-2*v);
      return add(p,mix(sub(a.center,a.p),sub(b.center,b.p),e));
    });
    joins.push({id:m.a+':'+m.b+':'+route,route,level:Math.max(a.level,b.level),points,centerPoints,bankStart:a.bank,bankEnd:b.bank,bank:Math.max(a.bank,b.bank),box:bounds(points),patterns});
  }
  return {lanes,joins,centers,nodeMarks,bounds:bounds([...lanes,...joins].flatMap(l=>l.points)),orders,diagnostics:{
    runs:trunks.length,junctions:g.incident.size,relaxed:[],covered:new Set(lanes.map(l=>l.route)).size,
    sourceEdges:g.roads.length,certifiedEdges:sourceToTrunk.filter(Boolean).length,
    constrainedPorts,throughPairs:next.size/2,spineVertices:trunks.reduce((n,t)=>n+t.spine.length,0),lockedAnchors:fixed.size}};
}
