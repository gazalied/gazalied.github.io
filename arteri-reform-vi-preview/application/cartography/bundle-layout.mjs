// Independent graph layout. Coordinates are schematic units, initially 100
// projected metres per unit. Ribbon dimensions are defined in the same units.
import {arteriStyle,bundleEnvelope} from './cartographic-style.mjs';
export const DESIGN_PITCH = arteriStyle.pitch;
const octant = Math.PI / 4;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sub = (a,b) => [a[0]-b[0], a[1]-b[1]];
const dot = (a,b) => a[0]*b[0]+a[1]*b[1];
const cross = (a,b) => a[0]*b[1]-a[1]*b[0];
const magnitude = p => Math.hypot(...p);

export const envelope=bundleEnvelope;

function nearbyPairs(legs, anchors) {
  const cells = new Map();
  const candidates = [];
  const size = 2.5;
  for (const [id,leg] of legs.entries()) {
    const a=anchors[leg.a], b=anchors[leg.b];
    const expand=Math.min(4, leg.half+1.6);
    const found=new Set();
    const nx=Math.ceil(leg.length/size);
    const added=new Set();
    for (let i=0;i<=nx;i++) {
      const x=(a[0]+(b[0]-a[0])*i/nx)/size;
      const y=(a[1]+(b[1]-a[1])*i/nx)/size;
      for(let j=Math.floor(x-expand/size);j<=Math.floor(x+expand/size);j++){
        for(let k=Math.floor(y-expand/size);k<=Math.floor(y+expand/size);k++){
          const key=j+':'+k;
          if(added.has(key))continue;
          added.add(key);
          let bin=cells.get(key);
          if(!bin)cells.set(key,bin=[]);
          for(const other of bin)found.add(other);
          bin.push(id);
        }
      }
    }
    for(const other of found){
      const q=legs[other];
      if(leg.road===q.road||leg.a===q.a||leg.a===q.b||leg.b===q.a||leg.b===q.b)continue;
      if(Math.abs(dot(q.axis,leg.axis))<.92)continue;
      const n=[-leg.axis[1],leg.axis[0]];
      const u=sub(anchors[q.a],a),v=sub(anchors[q.b],a);
      const p=dot(u,leg.axis),s=dot(v,leg.axis);
      const start=Math.max(0,Math.min(p,s)), end=Math.min(leg.length,Math.max(p,s));
      if(end-start<.24)continue;
      const t=clamp((.5*(start+end)-p)/(s-p),0,1);
      const sep=dot(u,n)*(1-t)+dot(v,n)*t, need=leg.half+q.half+arteriStyle.corridorClearance;
      // Keep intentional intersections and already distant corridors outside
      // this clearance constraint. The latter allows local bounded solving.
      if(dot(u,n)*dot(v,n)<-.02||Math.abs(sep)>need+1.25)continue;
      candidates.push({i:id,j:other,t,f:.5*(start+end)/leg.length,n:sep<0?n.map(x=>-x):n,need});
    }
  }
  return candidates;
}

// Fit the dominant axis of a whole through-run. Adjacent road legs only
// get paired when there is both direction and common service evidence.
function throughBands(legs,roads,anchors){
  const byNode=new Map(),opposite=new Int32Array(2*legs.length).fill(-1);
  for(const [i,l] of legs.entries())for(const [end,node] of [[0,l.a],[1,l.b]]){
    let list=byNode.get(node);if(!list)byNode.set(node,list=[]);
    list.push(2*i+end);
  }
  for(const list of byNode.values()){
    const options=[];
    for(let a=0;a<list.length;a++)for(let b=a+1;b<list.length;b++){
      const p=list[a],q=list[b],u=legs[p>>1],v=legs[q>>1];
      const facing=dot(u.axis,v.axis)*(p%2===q%2?-1:1);
      if(facing<.88)continue;
      const shared=roads[u.road].routes.filter(r=>roads[v.road].routes.includes(r)).length;
      if(!shared)continue;
      options.push({p,q,score:facing+.09*Math.log2(1+shared)});
    }
    options.sort((a,b)=>b.score-a.score||a.p-b.p||a.q-b.q);
    for(const {p,q} of options)if(opposite[p]===-1&&opposite[q]===-1){
      opposite[p]=q;opposite[q]=p;
    }
  }
  const used=new Uint8Array(legs.length),bands=[];
  function walk(start){
    let port=start,block=null;
    const save=()=>{
      if(!block||block.length<.85||block.legs.length<2)return;
      const {normal,axis,signs,legs:group}=block;
      const nodes=[...block.nodes];
      const target=nodes.reduce((sum,id)=>sum+dot(anchors[id],normal),0)/nodes.length;
      bands.push({nodes,normal,target});
      for(let i=0;i<group.length;i++){
        const leg=legs[group[i]];
        leg.preferred=axis.map(n=>n*signs[i]);
        leg.aligned=true;
      }
    };
    while(port>=0&&!used[port>>1]){
      const i=port>>1,l=legs[i],sign=port%2?-1:1;
      used[i]=1;
      const angle=Math.atan2(l.axis[1]*sign,l.axis[0]*sign),key=Math.round(angle/octant);
      const axis=[Math.cos(key*octant),Math.sin(key*octant)],normal=[-axis[1],axis[0]];
      const target=(a,b)=>[Math.min(a,b),Math.max(a,b)];
      const [lo,hi]=target(dot(anchors[l.a],normal),dot(anchors[l.b],normal));
      if(!block||dot(axis,block.axis)<.999||Math.max(hi,block.hi)-Math.min(lo,block.lo)>1.55){
        save();
        block={axis,normal,lo,hi,length:0,legs:[],signs:[],nodes:new Set()};
      }
      block.lo=Math.min(lo,block.lo);block.hi=Math.max(hi,block.hi);
      block.length+=l.length;block.legs.push(i);block.signs.push(sign);
      block.nodes.add(l.a);block.nodes.add(l.b);
      port=opposite[port^1];
    }
    save();
  }
  for(let port=0;port<opposite.length;port++)if(opposite[port]===-1&&!used[port>>1])walk(port);
  for(let i=0;i<legs.length;i++)if(!used[i])walk(2*i);
  return bands;
}

// A few congested junction neighbourhoods get more schematic room before
// local constraints run. Each radial transform is monotone and is the
// identity at its boundary. Disjoint supports keep metro anchors stable.
function expandJunctions(anchors,legs,counts){
  const size=4,bins=new Map();
  for(const {a,b,length,half} of legs){
    if(length>2.7||half<.45)continue;
    const p=anchors[a],q=anchors[b];
    const mid=p.map((v,i)=>(v+q[i])*.5),key=mid.map(v=>Math.floor(v/size)).join(':');
    let bin=bins.get(key);
    if(!bin)bins.set(key,bin={sum:0,center:[0,0]});
    const weight=Math.max(0,half-.32)*(1.8+Math.max(counts[a],counts[b])*.40)/(1+length*.23);
    bin.center[0]+=mid[0]*weight;bin.center[1]+=mid[1]*weight;bin.sum+=weight;
  }
  const centers=[];
  for(const bin of [...bins.values()].sort((a,b)=>b.sum-a.sum)){
    if(bin.sum<10||centers.length>=22)break;
    const center=bin.center.map(v=>v/bin.sum),radius=clamp(4.8+Math.sqrt(bin.sum)*.75,7,10);
    if(centers.some(c=>magnitude(sub(center,c.center))<radius+c.radius))continue;
    centers.push({center,radius,strength:clamp(.48+bin.sum*.021,.65,1.55)});
  }
  if(!centers.length)return centers;
  for(const p of anchors)for(const {center,radius,strength} of centers){
    const delta=sub(p,center),t=magnitude(delta)/radius;
    if(t>=1)continue;
    const factor=strength*(1-t)**2;
    p[0]+=delta[0]*factor;p[1]+=delta[1]*factor;break;
  }
  for(const l of legs){
    const delta=sub(anchors[l.b],anchors[l.a]);l.length=magnitude(delta);
    l.axis=delta.map(v=>v/l.length);
    if(!l.aligned)l.preferred=l.axis;
  }
  return centers;
}

export async function solveBundleGraph(roads, stops, lanes, yielding=async()=>{}, reserves=[]) {
  const start=performance.now(), anchors=[], byNode=new Map(), chains=[], legs=[], counts=[], importance=[];
  const newPoint=p=>{anchors.push(p.slice());counts.push(0);importance.push(0);return anchors.length-1;};
  const node=(key,p)=>{
    if(!byNode.has(key))byNode.set(key,newPoint(p));
    return byNode.get(key);
  };
  const radii=[];
  for (const [i,c] of roads.entries()){
    const ids=c.points.map((p,j)=>j===0?node(c.a,p):j===c.points.length-1?node(c.b,p):newPoint(p));
    chains.push(ids);
    const half=envelope(reserves[i]??lanes[i].detailed.length)*.5;
    for(const id of [ids[0],ids.at(-1)]){
      counts[id]++;
      radii[id]=Math.max(radii[id]||0,half);
    }
  }
  // GTFS can describe distinct platform/port identities at the same
  // coordinate. Seed a short approach along its neighboring street course
  // without merging their IDs or moving the source stop coordinates.
  const directions=new Map();
  for(const ids of chains)for(let j=1;j<ids.length;j++){
    const a=ids[j-1],b=ids[j],delta=sub(anchors[b],anchors[a]);
    if(magnitude(delta)<.0001)continue;
    if(!directions.has(a))directions.set(a,delta);
    if(!directions.has(b))directions.set(b,delta.map(x=>-x));
  }
  let seeded=0;
  for(const ids of chains)for(let j=1;j<ids.length;j++){
    const a=ids[j-1],b=ids[j];
    if(a===b)throw Error('A corridor repeats a control point without travel.');
    if(magnitude(sub(anchors[b],anchors[a]))>=.0001)continue;
    const hint=directions.get(b)||directions.get(a)||[1,0];
    const step=.08/magnitude(hint),p=anchors[a];
    anchors[b]=[p[0]+hint[0]*step,p[1]+hint[1]*step];
    seeded++;
  }
  for(const [i,ids] of chains.entries()){
    const half=envelope(reserves[i]??lanes[i].detailed.length)*.5;
    for(let j=1;j<ids.length;j++){
      const a=ids[j-1],b=ids[j],d=sub(anchors[b],anchors[a]), length=magnitude(d);
      if(length<.0001)throw Error('Two cartographic control points coincide.');
      const axis=d.map(x=>x/length);
      const theta=Math.atan2(d[1],d[0]), snap=Math.round(theta/octant)*octant;
      const aligned=Math.abs(snap-theta)<.34&&length>.32;
      const preferred=aligned?[Math.cos(snap),Math.sin(snap)]:axis;
      legs.push({road:i,a,b,axis,length,half,preferred,aligned});
    }
  }
  for(const stop of stops){
    for(const p of stop.stations){
      if(!byNode.has(p.node))continue;
      const id=byNode.get(p.node);
      importance[id]=Math.max(importance[id],stop.verified?3:stop.terminal?2:1);
    }
  }
  const expanded=expandJunctions(anchors,legs,counts);
  const portRooms=new Float64Array(anchors.length),incident=new Map();
  for(const l of legs)for(const [node,sign] of [[l.a,1],[l.b,-1]]){
    if(!incident.has(node))incident.set(node,[]);
    incident.get(node).push({out:l.axis.map(v=>sign*v),half:l.half,l});
  }
  for(const [id,arms] of incident){
    const half=radii[id]??Math.max(...arms.map(a=>a.half));
    portRooms[id]=counts[id]>2?half*1.14+.18*(counts[id]-2):importance[id]?.30+half*.66:half*.44;
    // Nearby diverging arms need space before the first turn. At a shared
    // port the splay demand is bounded, since both arms must touch there.
    for(let i=1;i<arms.length;i++)for(let j=0;j<i;j++){
      const a=arms[i],b=arms[j],cos=dot(a.out,b.out);
      if(cos<.25||cos>.997)continue;
      const separation=Math.sqrt(2-2*cos);
      const reach=(a.half+b.half+arteriStyle.corridorClearance)/separation;
      portRooms[id]=Math.max(portRooms[id],Math.min(reach,1.7+half*.95));
    }
  }
  for(const l of legs){
    const want=portRooms[l.a]+portRooms[l.b];
    l.min=Math.min(want,l.length*2.55+.38);
  }
  const bands=throughBands(legs,roads,anchors);
  const pairs=nearbyPairs(legs,anchors), positions=anchors.map(p=>p.slice());
  const gx=new Float64Array(anchors.length),gy=new Float64Array(anchors.length),weights=new Float64Array(anchors.length);
  const impulse=(i,x,y,w)=>{gx[i]+=x*w;gy[i]+=y*w;weights[i]+=w;};
  const at=(i,j,t)=>[positions[i][0]*(1-t)+positions[j][0]*t,positions[i][1]*(1-t)+positions[j][1]*t];
  const deficit=pair=>{
    const a=legs[pair.i],b=legs[pair.j];
    return Math.max(0,pair.need-dot(sub(at(b.a,b.b,pair.t),at(a.a,a.b,pair.f)),pair.n));
  };
  const initialDeficit=pairs.reduce((n,p)=>n+deficit(p),0);
  const pressure=new Float64Array(anchors.length);
  for(const l of legs){
    const need=clamp((l.min-l.length)/(l.length+.44),0,2);
    pressure[l.a]=Math.max(pressure[l.a],need);pressure[l.b]=Math.max(pressure[l.b],need);
  }
  for(const p of pairs){
    const shortage=clamp(deficit(p)/(p.need||1),0,1);
    for(const id of [legs[p.i].a,legs[p.i].b,legs[p.j].a,legs[p.j].b])pressure[id]=Math.max(pressure[id],shortage);
  }
  for(let round=0;round<38;round++){
    gx.fill(0);gy.fill(0);weights.fill(0);
    for(const [i,p] of anchors.entries()){
      const d=sub(p,positions[i]);
      impulse(i,...d,(importance[i]?0.74+importance[i]*.14:.47)/(1+pressure[i]*.52));
    }
    for(const l of legs){
      const {a,b,preferred,aligned}=l,d=sub(positions[b],positions[a]);
      const advance=dot(d,preferred),normal=[-preferred[1],preferred[0]];
      const push=Math.max(0,l.min-advance);
      const turn=dot(d,normal)*(aligned?.49:.23);
      const x=preferred[0]*push-normal[0]*turn,y=preferred[1]*push-normal[1]*turn;
      impulse(a,-x,-y,1.08);impulse(b,x,y,1.08);
    }
    for(const band of bands)for(const id of band.nodes){
      const d=band.target-dot(positions[id],band.normal);
      impulse(id,band.normal[0]*d,band.normal[1]*d,1.18);
    }
    for(const p of pairs){
      const shortage=deficit(p);
      if(shortage<.001)continue;
      const a=legs[p.i],b=legs[p.j], [x,y]=p.n.map(n=>n*shortage);
      impulse(a.a,-x,-y,1.6*(1-p.f));impulse(a.b,-x,-y,1.6*p.f);
      impulse(b.a,x,y,1.6*(1-p.t));impulse(b.b,x,y,1.6*p.t);
    }
    for(let i=0;i<positions.length;i++){
      const p=positions[i], anchor=anchors[i], f=.62/weights[i];
      const dx=p[0]+gx[i]*f-anchor[0],dy=p[1]+gy[i]*f-anchor[1];
      const limit=(importance[i]>=3?1.55:1.65)+Math.min(2.2,portRooms[i]*.62+pressure[i]*.43);
      const step=Math.min(1,limit/(Math.hypot(dx,dy)||1));
      p[0]=anchor[0]+dx*step;p[1]=anchor[1]+dy*step;
    }
    if(round%5===4)await yielding();
  }
  // Keep geographic ordering wherever short approach constraints conflict.
  // Damping is local so one compressed link cannot shrink a different
  // district's allocation. Recheck incident links after every pass.
  const displacement=positions.map((p,i)=>sub(p,anchors[i]));
  const factor=new Float64Array(anchors.length).fill(1), affected=new Set();
  function revise(){
    for(const [i,p] of positions.entries()){
      const a=anchors[i],d=displacement[i];
      p[0]=a[0]+d[0]*factor[i];p[1]=a[1]+d[1]*factor[i];
    }
  }
  const reversed=l=>dot(sub(positions[l.b],positions[l.a]),l.axis)<Math.min(.004,l.length*.3);
  for(let pass=0;pass<14;pass++){
    const bad=new Set();
    for(const l of legs)if(reversed(l)){bad.add(l.a);bad.add(l.b);}
    if(!bad.size)break;
    for(const id of bad){factor[id]*=.5;affected.add(id);}
    revise();
  }
  let damping=1;
  for(const l of legs)if(reversed(l)){
    const ahead=dot(sub(positions[l.b],positions[l.a]),l.axis);
    damping=Math.min(damping,.88*l.length/(l.length-ahead));
  }
  if(damping<1){for(let i=0;i<factor.length;i++)factor[i]*=damping;revise();}
  const nodes=new Map([...byNode].map(([id,index])=>[id,positions[index]]));
  const bounds=[Infinity,Infinity,-Infinity,-Infinity];
  for(const [x,y] of positions){
    bounds[0]=Math.min(bounds[0],x);bounds[1]=Math.min(bounds[1],y);
    bounds[2]=Math.max(bounds[2],x);bounds[3]=Math.max(bounds[3],y);
  }
  return {
    points:chains.map(ids=>ids.map(id=>positions[id])), nodes, bounds,
    clearance:{pairs:pairs.length,seeded,throughBands:bands.length,expandedJunctions:expanded.length,before:initialDeficit,
      after:pairs.reduce((n,p)=>n+deficit(p),0),dampedControls:affected.size,damping},
    ms:performance.now()-start
  };
}

function directionAt(roads,arc,arrive){
  const p=roads[Math.abs(arc)-1]?.points;
  if(!p)return [0,0];
  if(arc>0)return arrive?sub(p.at(-1),p.at(-2)):sub(p[1],p[0]);
  return arrive?sub(p[0],p[1]):sub(p.at(-2),p.at(-1));
}

// Compare service pairs at both ends of a shared path. An ambiguous
// same-route variant casts no vote. Contradictory votes cost equally.
export function orderByBranches(roads, lanes, paths, patterns) {
  const next=new Map();
  function set(route,arc,succ){
    let group=next.get(arc);
    if(!group)next.set(arc,group=new Map());
    if(!group.has(route))group.set(route,succ);
    else if(group.get(route)!==succ)group.set(route,0);
  }
  for(const pattern of patterns){
    const arcs=paths[pattern.key]||[];
    for(let k=1;k<arcs.length;k++){
      const a=arcs[k-1],b=arcs[k],e=roads[Math.abs(a)-1],f=roads[Math.abs(b)-1];
      if(!e||!f||Math.abs(a)===Math.abs(b)||(a>0?e.b:e.a)!==(b>0?f.a:f.b))continue;
      set(pattern.route,a,b);set(pattern.route,-b,-a);
    }
  }
  const verdict=(start,a,b)=>{
    let arc=start;
    for(let depth=0;depth<18;depth++){
      const n=next.get(arc),u=n?.get(a),v=n?.get(b);
      if(!u||!v)return 0;
      if(u===v){arc=u;continue;}
      const approach=directionAt(roads,arc,true);
      const angle=k=>{const exit=directionAt(roads,k,false);return Math.atan2(cross(approach,exit),dot(approach,exit));};
      const delta=angle(v)-angle(u);
      return Math.abs(delta)>.08?Math.sign(delta):0;
    }
    return 0;
  };
  let preferences=0,unsatisfied=0,originalConflicts=0;
  const ordered=lanes.map((row,i)=>{
    const groups=row.detailed;
    if(groups.length<2)return row;
    const scores=groups.map(()=>new Int16Array(groups.length));
    for(let a=0;a<groups.length;a++)for(let b=a+1;b<groups.length;b++){
      let vote=0;
      for(const x of groups[a])for(const y of groups[b]){
        vote+=verdict(i+1,x,y)-verdict(-i-1,x,y);
      }
      scores[a][b]=vote;scores[b][a]=-vote;
      preferences+=Math.abs(vote);
      originalConflicts+=Math.max(0,-vote);
    }
    const result=[];
    for(let a=0;a<groups.length;a++){
      let loss=0;
      for(const b of result)loss+=Math.max(0,-scores[a][b]);
      let best=loss,slot=0;
      for(let j=0;j<result.length;j++){
        loss+=scores[a][result[j]];
        if(loss<=best){slot=j+1;best=loss;}
      }
      result.splice(slot,0,a);
    }
    for(let a=0;a<result.length;a++)for(let b=a+1;b<result.length;b++){
      unsatisfied+=Math.max(0,-scores[result[a]][result[b]]);
    }
    return {...row,detailed:result.map(j=>groups[j])};
  });
  return {ordered,preferences,unsatisfied,originalConflicts};
}

export function validateBundleScene(layout){
  const nodes=new Map();
  if(!layout.bounds.every(Number.isFinite)||!layout.corridors.length)throw Error('Empty bundle scene.');
  for(const road of layout.corridors){
    if(road.points.length<2||road.points.some(p=>!p.every(Number.isFinite)))throw Error('Invalid corridor geometry.');
    for(let i=1;i<road.points.length;i++){
      if(magnitude(sub(road.points[i],road.points[i-1]))<.0001)throw Error('Zero-length corridor leg.');
    }
    for(const [node,point] of [[road.a,road.points[0]],[road.b,road.points.at(-1)]]){
      if(nodes.has(node)&&magnitude(sub(nodes.get(node),point))>1e-7)throw Error('Disconnected cartographic port.');
      nodes.set(node,point);
    }
  }
  for(const stop of layout.stops)for(const mark of stop.stations){
    if(!nodes.has(mark.node)||mark.routes.some(route=>!stop.routes.includes(route)))throw Error('Invalid boarding marker.');
  }
}
