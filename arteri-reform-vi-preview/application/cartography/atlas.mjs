import {defaultDesign,movementDimensions,normalizeDesign} from './design-style.mjs';
import {distinguishSharedColors} from './semantic-appearance.mjs';
import {semanticEvidence} from './semantic-evidence.mjs';
import {resolveSemanticScene} from './semantic-layout.mjs';
import {movementChannels} from './movement-channels.mjs';
import {resolveMovementScene} from './movement-layout.mjs';
import {laneReserves,compileLaneSlots} from './lane-ink.mjs';
import {resolveStations} from '../transit/station-geometry.mjs';
import {tripGuides} from './trip-guides.mjs';
import {project} from '../maps/viewport.mjs';
import {settleJunctions,trimEndApproaches} from './shape-design.mjs';
import {boardingBearings} from './schematic-layout.mjs';
import {passengerGraph} from './passenger-graph.mjs';
import {classifyLanes} from './service-lanes.mjs';
import {patternPaths} from '../transit/pattern-paths.mjs';
import {unifyCarriageways,pruneUnservedEnds} from './carriageways.mjs';
import {passengerTopology} from './passenger-topology.mjs';
import {stationGroups} from './station-groups.mjs';
import {DESIGN_PITCH,solveBundleGraph,orderByBranches,validateBundleScene} from './bundle-layout.mjs';

const UNIT=100, clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const length=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const lengthOf=p=>p.reduce((n,b,i)=>i?n+length(p[i-1],b):n,0);
const key=(x,y)=>x+y*10000000;
const sq=(x,y)=>x*x+y*y;
const unit=([x,y])=>[x/UNIT,y/UNIT];
const pairOf=(a,b)=>JSON.stringify(a<b?[a,b]:[b,a]);
const layer=r=>{
  const n=Number(r?.type);
  if(r?.type==null||r.type==='')return 'road';
  if(n===0||n>=900&&n<=999)return 'tram';
  if(n===1||n===2||n===12||n>=100&&n<200||n>=400&&n<500)return 'rail';
  if(n===4||n>=1000&&n<1100||n>=1200&&n<1300)return 'water';
  if(n!==3&&n!==11&&!(n>=700&&n<=899))return String(n);
  return 'road';
};
function projection(p,a,b){
  const dx=b[0]-a[0],dy=b[1]-a[1],v=sq(dx,dy);
  const t=v?clamp(((p[0]-a[0])*dx+(p[1]-a[1])*dy)/v,0,1):0;
  const x=a[0]+t*dx,y=a[1]+t*dy;
  return {d:sq(p[0]-x,p[1]-y),t};
}
function simplify(points,tol,indices=false){
  if(points.length<=2)return indices?points.map((_,i)=>i):points;
  const last=points.length-1,keep=new Uint8Array(points.length);keep[0]=keep[last]=1;
  const stack=[[0,last]];
  while(stack.length){
    const [a,b]=stack.pop();let best=tol*tol,k=-1;
    for(let i=a+1;i<b;i++){const {d}=projection(points[i],points[a],points[b]);if(d>best){best=d;k=i;}}
    if(k>=0){keep[k]=1;stack.push([a,k],[k,b]);}
  }
  return indices?points.flatMap((_,i)=>keep[i]?[i]:[]):points.filter((_,i)=>keep[i]);
}
function sample(points,step){
  const out=[points[0]],last=points.at(-1);let carried=0;
  // Retain strong street turns between roughly equally spaced line samples.
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],dist=length(a,b);if(!dist)continue;
    let at=step-carried;
    for(;at<dist;at+=step){const t=at/dist;out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}
    carried=dist-(at-step);
    if(i<points.length-1&&carried>step*.42){
      const c=points[i+1],next=length(b,c),dot=((b[0]-a[0])*(c[0]-b[0])+(b[1]-a[1])*(c[1]-b[1]))/(dist*next||1);
      if(next>step*.36&&dot<.48){out.push(b);carried=0;}
    }
  }
  if(length(out.at(-1),last)>.01)out.push(last);
  return out;
}
function catalog(feed,geoms,selected){
  const byId=new Map(feed.routes.map(r=>[r.id,r])),coverage=new Map(),callCount=new Map(),trips=new Map(),sharedStops=new Map();
  for(const s of feed.stops){
    const rs=s.routes.filter(r=>selected.has(r));
    for(const r of rs)callCount.set(r,(callCount.get(r)||0)+1);
    for(let i=0;i<rs.length;i++)for(let j=i+1;j<rs.length;j++){
      const pair=pairOf(rs[i],rs[j]);sharedStops.set(pair,(sharedStops.get(pair)||0)+1);
    }
  }
  for(const p of feed.patterns)trips.set(p.route,(trips.get(p.route)||0)+p.trips);
  for(const g of geoms)coverage.set(g.route,Math.max(coverage.get(g.route)||0,g.meters));
  const service=new Map([...selected].map(r=>[r,Math.log1p(trips.get(r)||0)*1.5+Math.log1p(callCount.get(r)||0)]));
  const first=new Map();
  for(const g of geoms)if(!first.has(g.route))first.set(g.route,g.i);
  const sort=[...selected].filter(r=>coverage.has(r)).sort((a,b)=>service.get(b)-service.get(a)||coverage.get(b)-coverage.get(a)||first.get(a)-first.get(b));
  return {routes:sort,service,sharedStops,priority:new Map(sort.map((r,i)=>[r,i])),kind:new Map(sort.map(r=>[r,layer(byId.get(r))]))};
}
async function buildRoadGraph(geoms,info,step,report,yielding,trace){
  const vertices=[],edges=new Map(),bins=new Map(),tracks=[],users=new Map();
  const cell=Math.max(step,90),byCell=(x,y,m)=>key(Math.floor(x/cell),Math.floor(y/cell))+m;
  const modes=new Map(['road','rail','tram','water'].map((m,i)=>[m,(i+1)*1e12]));
  let nextMode=5,joined=0,joinedRuns=0,observations=0;
  let matchedLinks;
  const link=(a,b,r,estimate)=>{
    if(a===b)return;
    matchedLinks?.push([a,b]);
    const l=Math.min(a,b),h=Math.max(a,b),code=l+10000000*h;
    let e=edges.get(code);
    if(!e){e={a:l,b:h,routes:new Set(),estimate};edges.set(code,e);}
    e.routes.add(r);
  };
  const trackEvidence=trace?[]:null;
  for(const [progress,g] of geoms.entries()){
    if(trace)matchedLinks=[];
    // Estimates from stops never create evidence for bundling.
    const pts=g.source?sample(simplify(g.points,7),step):g.points;
    const indices=new Array(pts.length),picked=new Array(pts.length),joinedAt=new Array(pts.length);
    const modeName=info.kind.get(g.route)||'road';
    const related=new Set(info.routes.filter(r=>(info.sharedStops.get(pairOf(g.route,r))||0)>1));
    if(!modes.has(modeName))modes.set(modeName,nextMode++*1e12);
    const mode=modes.get(modeName),T=tracks.length;
    const tangents=pts.map((p,i)=>{
      const a=pts[Math.max(0,i-1)],b=pts[Math.min(i+1,pts.length-1)],d=length(a,b)||1;
      return [(b[0]-a[0])/d,(b[1]-a[1])/d];
    });
    if(g.source)for(const [i,p] of pts.entries()){
      const [x,y]=p,[tx,ty]=tangents[i],cx=Math.floor(x/cell),cy=Math.floor(y/cell);let best=Infinity,win=null;
      const prev=picked[i-1];
      for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++){
        const list=bins.get(key(cx+u,cy+v)+mode);if(!list)continue;
        for(const ref of list){
          const a=vertices[ref.id],dx=x-a[0],dy=y-a[1],d=sq(dx,dy);
          if(d>10500)continue;
          const dot=tx*ref.tx+ty*ref.ty;if(Math.abs(dot)<.86)continue;
          const along=(dx*ref.tx+dy*ref.ty),across=(dx*ref.ty-dy*ref.tx);
          const serves=users.get(ref.id);
          const sameRoute=ref.route===g.route||serves?.has(g.route);
          const sharesStops=related.has(ref.route);
          const clearance=sameRoute?(dot<0?91:53):dot<0&&sharesStops?68:23;
          if(Math.abs(across)>clearance||Math.abs(along)>step*.91)continue;
          const dir=dot<0?-1:1;
          const advance=prev?.track===ref.track&&prev.dir===dir?(ref.index-prev.index)*dir:-1;
          const score=across*across+along*along*.32+(1-Math.abs(dot))*350-(advance>=0&&advance<=3?830:0);
          if(score<best){best=score;win={...ref,dir,weak:Math.abs(across)>(sameRoute?39:26),sameRoute};}
        }
      }
      picked[i]=win;
    }
    for(let i=0;i<picked.length;){
      const first=picked[i];if(!first){i++;continue;}
      let end=i+1,strict=Number(!first.weak),same=Number(first.sameRoute);
      while(end<picked.length){
        const prev=picked[end-1],at=picked[end];
        if(!at||at.track!==first.track||at.dir!==first.dir)break;
        const n=(at.index-prev.index)*first.dir;
        if(n<0||n>3)break;
        strict+=!at.weak;same+=at.sameRoute;
        end++;
      }
      // A crossing or two nearby vertices on different roads are insufficient.
      const dist=(end-i-1)*step;
      const supported=strict>=3||same>=5&&dist>=150||dist>=380;
      if(end-i>=3&&dist>=65&&supported&&Math.abs(picked[end-1].index-first.index)>=2){
        for(let j=i;j<end;j++)joinedAt[j]=picked[j];
        joined+=end-i;joinedRuns++;
      }
      i=end;
    }
    // Recover short gaps in a confirmed match. Ramps, opposite platforms and
    // coarse samples must not split a shared road into independent little arcs.
    for(let i=0;i<joinedAt.length;){
      if(joinedAt[i]){i++;continue;}
      const start=i;while(i<joinedAt.length&&!joinedAt[i])i++;
      const a=joinedAt[start-1],b=joinedAt[i],n=i-start+1;
      if(!a||!b||a.track!==b.track||a.dir!==b.dir)continue;
      const progress=(b.index-a.index)*a.dir;
      if(progress<1||progress>n*1.7+2||n>(a.sameRoute&&b.sameRoute?10:5))continue;
      const ref=tracks[a.track],can=[];
      for(let j=start;j<i;j++){
        const at=a.index+a.dir*Math.round(progress*(j-start+1)/n),id=ref[at];
        const max=a.sameRoute&&b.sameRoute?101:51;
        if(length(vertices[id],pts[j])>max)break;
        can.push({id,index:at,track:a.track,dir:a.dir,sameRoute:a.sameRoute&&b.sameRoute});
      }
      if(can.length===i-start)for(let j=0;j<can.length;j++){joinedAt[start+j]=can[j];joined++;}
    }
    let previous=null,lastId=null;
    for(const [i,p] of pts.entries()){
      const at=joinedAt[i];
      const id=indices[i]=at?.id??vertices.push(p)-1;
      if(at){
        let served=users.get(id);if(!served)users.set(id,served=new Set());
        served.add(g.route);
      }
      if(lastId!==null&&lastId!==id){
        if(at&&previous&&at.track===previous.track&&at.dir===previous.dir&&(at.index-previous.index)*at.dir>1){
          const ids=tracks[at.track];let k=previous.index;
          while(k!==at.index){const next=k+at.dir;link(ids[k],ids[next],g.route,false);k=next;}
        }else link(lastId,id,g.route,!g.source);
      }
      lastId=id;previous=at;
    }
    if(g.source)for(const [i,p] of pts.entries()){
      if(joinedAt[i])continue;
      const k=byCell(...p,mode),[tx,ty]=tangents[i];let group=bins.get(k);if(!group)bins.set(k,group=[]);
      group.push({id:indices[i],index:i,track:T,tx,ty,route:g.route});
    }
    if(trackEvidence)trackEvidence.push({route:g.route,key:g.key,pattern:g.pattern,
      links:matchedLinks,indices,source:!!g.source});
    tracks.push(indices);observations+=pts.length;
    if((progress+1)%36===0){report({name:'Match shared corridors',percent:14+Math.floor(47*(progress+1)/geoms.length),done:progress+1,total:geoms.length});await yielding();}
  }
  const routeOrder=(a,b)=>info.priority.get(a)-info.priority.get(b);
  const prepared=[...edges.values()].map((e,i)=>({...e,i,routes:[...e.routes].sort(routeOrder)}));
  return {vertices,edges:prepared,observations,joined,joinedRuns,trackEvidence};
}
function corridors(graph,trace){
  const {vertices,anchored}=graph,adj=new Map(),edges=[];
  for(const e of graph.edges){
    const routes=e.routes;
    if(!routes.length)continue;
    const row={...e,routes,sig:JSON.stringify(routes)+(e.estimate?'~':'')};
    edges.push(row);
    for(const x of [e.a,e.b]){let a=adj.get(x);if(!a)adj.set(x,a=[]);a.push(row);}
  }
  const visited=new Uint8Array(graph.edges.length),out=[];
  const branch=x=>{const a=adj.get(x);return anchored.has(x)||a.length!==2||a[0].sig!==a[1].sig;};
  function walk(start,first){
    let cursor=start,e=first;const ids=[start];
    while(e&&!visited[e.i]){
      visited[e.i]=1;cursor=e.a===cursor?e.b:e.a;ids.push(cursor);
      if(branch(cursor)||cursor===start)break;
      e=adj.get(cursor).find(row=>!visited[row.i]);
    }
    if(ids.length<2)return;
    // Keep both ends of every closed loop distinct during simplification.
    const write=ids=>{
      const a=vertices[ids[0]],b=vertices[ids.at(-1)],dx=b[0]-a[0],dy=b[1]-a[1];
      if((Math.abs(dx)>=Math.abs(dy)?dx:dy)<0)ids.reverse();
      const raw=ids.map(id=>vertices[id]);
      const meters=lengthOf(raw);
      const simplified=simplify(raw,clamp(22+meters*.055,19,150));
      const line=simplified.length>1?simplified:[raw[0],raw.at(-1)];
      const points=line.map(unit);
      return {a:ids[0],b:ids.at(-1),raw,points,routes:first.routes,estimate:first.estimate,meters,...(trace?{vertices:ids}:null)};
    };
    if(ids[0]===ids.at(-1)&&ids.length>3){const mid=Math.floor(ids.length/2);out.push(write(ids.slice(0,mid+1)),write(ids.slice(mid)));}
    else out.push(write(ids));
  }
  for(const [x,arcs] of adj)if(branch(x))for(const a of arcs)if(!visited[a.i])walk(x,a);
  for(const a of edges)if(!visited[a.i])walk(a.a,a);
  return out.filter(c=>c.a!==c.b||c.meters>.01);
}
function placeStops(feed,allow,origin){
  const {byStop}=resolveStations(feed),stops=[];
  const ends=new Set(feed.patterns.filter(p=>allow.has(p.route)).flatMap(p=>[p.stops[0],p.stops.at(-1)]));
  for(const s of feed.stops){
    const routes=s.routes.filter(r=>allow.has(r));if(!routes.length)continue;
    stops.push({id:stops.length,name:s.name,parent:byStop.get(s.id)?.id??null,raw:project(...s.xy,origin),stopIds:[s.id],carried:new Set(routes),
      terminal:ends.has(s.id),verified:byStop.has(s.id)});
  }
  return stops;
}
function locateStops(places,graph,drawing,bearings){
  const served=new Map();
  for(const e of graph.edges)for(const id of [e.a,e.b]){
    let a=served.get(id);if(!a)served.set(id,a=new Set());
    for(const r of e.routes)a.add(r);
  }
  return places.map(({id,name,parent,raw,stopIds,carried,terminal,verified})=>{
    const routes=[...carried],mark=graph.marks.get(id),nodes=new Map();
    for(const a of mark?.anchors||[]){
      if(!served.get(a.node)?.has(a.r))continue;
      let r=nodes.get(a.node);if(!r)nodes.set(a.node,r=[]);r.push(a.r);
    }
    const stations=[...nodes].map(([node,routes])=>({node,routes,pos:unit(drawing[node])}));
    const pos=drawing[mark?.node]&&nodes.has(mark.node)?unit(drawing[mark.node]):stations[0]?.pos??unit(raw);
    return {id,name,parent,pos,ground:unit(raw),stopIds,routes,stations,bearings:bearings.get(stopIds[0])||[],terminal,verified,attached:!!stations.length};
  });
}
const deflate=(roads,lanes)=>roads.map(({a,b,points,routes,estimate,rampTurn},i)=>({a,b,points,routes,estimate,
  ...(rampTurn?{rampTurn}:{}),...(lanes?{lanes:lanes[i]}:{})}));

// Sub-grid links have no visible length. Contract the link in the graph as
// well, so dropping it from the drawing cannot break a trip at that spot.
// A crossing with no shared edge is never contracted.
export async function compileAtlas(feed,selection,report=()=>{},yielding=async()=>{},preview=null,{profile=null,audit=null,trace=false,reform=false,design=null}={}){
  let previous=performance.now();
  function measure(stage){
    const current=performance.now();
    if(profile)profile[stage]=Math.round((current-previous)*10)/10;
    previous=current;
  }
  const selected=new Set(selection),active=feed.geometry.filter(g=>selected.has(g.route));
  if(!active.length)throw Error('No drawable routes in this selection.');
  const origin=active[0].coords[0],reference={origin,offset:[0,0],unit:UNIT};
  const g=active.map((o,i)=>{
    const points=[];
    for(const c of o.coords){const p=project(...c,origin);if(!points.length||length(points.at(-1),p)>.15)points.push(p);}
    return {...o,i,meters:lengthOf(points),points};
  }).filter(o=>o.points.length>1&&o.meters>.15);
  const info=catalog(feed,g,selected);
  g.sort((a,b)=>Number(b.source)-Number(a.source)||info.priority.get(a.route)-info.priority.get(b.route)||b.meters-a.meters||a.i-b.i);
  const step=Math.max(34,g.reduce((n,p)=>n+(p.source?p.meters:0),0)/260000);
  report({name:'Match shared corridors',percent:14,done:0,total:g.length});
  await yielding();
  const matched=await buildRoadGraph(g,info,step,report,yielding,trace);
  measure('corridorMatch');
  audit?.('matched',matched);
  const groups=placeStops(feed,selected,origin);
  const complexes=stationGroups(groups),guides=tripGuides(feed.patterns,g,groups);
  report({name:'Connect routes in stop order',percent:58});
  await yielding();
  const passenger=await passengerGraph(matched,groups,feed.patterns,info,step,report,yielding,guides,trace?audit:null);
  report({name:'Lay out the shared network',percent:78});
  await yielding();
  // Route fitting is local. A regional express must never pull neighbouring roads.
  if(trace)audit?.('passenger',passenger);
  const unified=unifyCarriageways({...passenger,pinned:new Set()},step,trace?audit:null);
  const carriageways=pruneUnservedEnds(unified);
  if(trace)audit?.('carriageways',carriageways);
  const graph=settleJunctions(trimEndApproaches(passengerTopology(carriageways,groups),step));
  const laneOrder=(a,b)=>info.priority.get(a)-info.priority.get(b);
  for(const e of graph.edges)e.routes.sort(laneOrder);
  measure('passengerGraph');
  if(trace)audit?.('topology',graph);
  const roads=corridors(graph,trace);
  const bearings=boardingBearings(feed,groups,g,selected);
  const stops=locateStops(groups,graph,graph.vertices,bearings);
  const paths=patternPaths(feed.patterns,roads,stops,g,selected,guides);
  const lanes=classifyLanes(roads,stops,feed,paths);
  measure('patternGraph');
  const patternRoutes=Object.fromEntries(feed.patterns.filter(p=>selected.has(p.route)).map(p=>[p.key,p.route]));
  const slotInput={engine:'arteri-default',corridors:roads.map((road,i)=>({...road,lanes:lanes[i]})),patternPaths:paths,patternRoutes};
  audit?.('cartographic',slotInput);
  if(reform){
    report({name:'Resolve schematic corridors and movements',percent:86});
    await yielding();
    const activeDesign=(reform==='reform-v'||reform==='reform-vi')?(design?normalizeDesign(design):defaultDesign):null;
    const semantic=reform==='reform-vi';
    const abstract=semantic?semanticEvidence(slotInput):(reform==='channels'||activeDesign)?movementChannels(slotInput):null;
    const scene=semantic?resolveSemanticScene(abstract.layout,movementDimensions(activeDesign),stops.map(s=>({...s,stations:s.stations.map(a=>({...a,node:abstract.sourceNodes.get(a.node)}))}))):resolveMovementScene(abstract?.layout??slotInput,activeDesign?movementDimensions(activeDesign):undefined,abstract?.spacing);
    if(abstract){
      for(const lane of scene.lanes)lane.sourceEdges=[...abstract.sources[lane.segment].get(lane.route)];
      Object.assign(scene.diagnostics,abstract.diagnostics);
    }
    const corridors=roads.map(({a,b,points,routes,estimate},i)=>({a,b,points:abstract?points:scene.centers[i]??points,routes,estimate}));
    for(const stop of stops){
      for(const station of stop.stations){
        const marks=scene.nodeMarks.get(abstract?abstract.sourceNodes.get(station.node):station.node);
        station.marks=station.routes.flatMap(route=>{
          const alternate=abstract?.terminalSources.get(route)?.get(station.node);
          const pos=marks?.get(route)??scene.nodeMarks.get(alternate)?.get(route);
          return pos?[{route,pos,...(semantic?{center:marks?.areaCenters?.get(route)??pos,bank:marks?.banks?.get(route)??1}:null)}]:[];
        });
        if(station.marks.length)station.pos=station.marks[Math.floor(station.marks.length/2)].pos;
      }
      const active=stop.stations.find(s=>s.marks.length);
      if(active)stop.pos=active.pos;
    }
    const ordinals=new Map(Object.keys(paths).map((key,i)=>[key,i]));
    const clip=n=>Math.round(n*10000)/10000;
    const drawGeometry=({points,box,centerPoints})=>({points:points.map(p=>p.map(clip)),box:box.map(clip),...(centerPoints?{centerPoints:centerPoints.map(p=>p.map(clip))}:null)});
    const packed={version:1,...(semantic?{displayColors:distinguishSharedColors(feed.routes,abstract.layout.corridors)}:null),lanes:scene.lanes.map(l=>({...l,...drawGeometry(l)})),joins:scene.joins.map(j=>({
      ...j,...drawGeometry(j),patterns:[...new Set(j.patterns.map(p=>ordinals.get(p.key)))]
    }))};
    packed.overview=scene.centers.flatMap((points,i)=>{
      if(!points?.length)return [];
      const routes=(abstract?.layout.corridors??slotInput.corridors)[i].routes;
      const box=points.reduce(([l,t,r,b],[x,y])=>[Math.min(l,x),Math.min(t,y),Math.max(r,x),Math.max(b,y)],
        [Infinity,Infinity,-Infinity,-Infinity]);
      return [{routes,segment:i,id:'overview:'+i,...drawGeometry({points,box})}];
    });
    const stats={...passenger.stats,routes:scene.diagnostics.covered,patterns:Object.keys(paths).length,stops:stops.length};
    measure('movementScene');
    return {style:'corridors',engine:'movement-layout',grid:{step:1},completeNetwork:true,stable:true,reference,
      bounds:scene.bounds,corridors,stops,stats,stationGroups:complexes,patternPaths:paths,patternRoutes,
      movementScene:packed,semanticLayout:semantic,styleConfig:activeDesign,design:{...scene.diagnostics,relaxed:scene.diagnostics.relaxed.length}};
  }

  const reserves=laneReserves(slotInput);
  audit?.('reserves',reserves);
  report({name:'Allocate room for service bundles',percent:85});
  await yielding();
  const drawn=await solveBundleGraph(roads,stops,lanes,yielding,reserves);
  measure('layout');
  for(const [i,road] of roads.entries())road.points=drawn.points[i];
  for(const stop of stops){
    const previous=stop.pos;
    for(const station of stop.stations){
      const p=drawn.nodes.get(station.node);
      if(p){
        if(previous[0]===station.pos[0]&&previous[1]===station.pos[1])stop.pos=p;
        station.pos=p;
      }
    }
  }
  report({name:'Order routes through junctions',percent:94});
  await yielding();
  const {ordered,...ordering}=orderByBranches(roads,lanes,paths,feed.patterns);
  measure('ordering');
  const stats={...passenger.stats,stops:stops.length,edges:graph.edges.length,corridors:roads.length,
    patterns:Object.keys(paths).length,routes:new Set(roads.flatMap(c=>c.routes)).size,
    shapedRoutes:new Set(g.filter(o=>o.source).map(o=>o.route)).size};
  const result={style:'corridors',engine:'arteri-default',grid:{step:1},laneDetail:true,stops,stationGroups:complexes,corridors:deflate(roads,ordered),
    patternPaths:paths,patternRoutes,bounds:drawn.bounds,reference,stats,stable:true,completeNetwork:true,
    design:{pitch:DESIGN_PITCH,clearance:drawn.clearance,ordering}};
  const {slots,junctions}=compileLaneSlots(result);
  result.laneSlots=slots;result.design.junctions=junctions;
  validateBundleScene(result);
  measure('scene');
  if(preview){preview({style:'preview',completeNetwork:true,stable:true,bounds:result.bounds,reference,corridors:result.corridors,stops:[]});await yielding();}
  return result;
}
