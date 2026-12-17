import {optimizeSchematic} from './schematic-search.mjs';
// World distances are in the atlas's 100 m units before schematic deformation.
// Geometry is resolved once. Screen drawing and selection use the same paths.
const EPSILON=1e-7, TAU=2*Math.PI;
export const movementStyle=Object.freeze({pitch:.153,stroke:.114,casing:.023,clearance:.10});
const add=([x,y],[u,v],t=1)=>[x+t*u,y+t*v];
const sub=([x,y],[u,v])=>[x-u,y-v];
const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const unit=([x,y])=>{const d=Math.hypot(x,y);return d>EPSILON?[x/d,y/d]:[1,0];};
const normal=([x,y])=>[-y,x];
const dot=([x,y],[u,v])=>x*u+y*v;
const cross=([x,y],[u,v])=>x*v-y*u;
const interpolate=(a,b,t)=>add(a,sub(b,a),t);
const edgeIndex=arc=>Math.abs(arc)-1;
const armPair=(a,b)=>a<b?a+':'+b:b+':'+a;
const angle=v=>Math.atan2(v[1],v[0]);
const selected=(arc,end)=>arc>0?end:1-end;
const armFor=(arc,end)=>2*edgeIndex(arc)+selected(arc,end);
const side=(end)=>end===0?1:-1;

function measure(points){
  const distances=[0];
  for(let i=1;i<points.length;i++)distances.push(distances[i-1]+length(points[i],points[i-1]));
  return distances;
}

function simplify(points,tolerance){
  const keep=new Uint8Array(points.length),stack=[[0,points.length-1]];
  keep[0]=keep[points.length-1]=1;
  while(stack.length){
    const [i,j]=stack.pop(),axis=sub(points[j],points[i]),span=dot(axis,axis);
    let largest=tolerance,at=-1;
    for(let k=i+1;k<j;k++){
      const t=span?Math.max(0,Math.min(1,dot(sub(points[k],points[i]),axis)/span)):0;
      const distance=length(points[k],add(points[i],axis,t));
      if(distance>largest){largest=distance;at=k;}
    }
    if(at>=0){keep[at]=1;stack.push([i,at],[at,j]);}
  }
  return points.filter((_,i)=>keep[i]);
}

function graphOf({corridors,patternPaths,patternRoutes}){
  const service=Array.from(corridors,()=>new Set());
  const transitions=new Map(),incident=new Map(),anchors=new Map();
  for(const [key,walk] of Object.entries(patternPaths)){
    const route=patternRoutes[key];
    if(typeof route!=='string')throw Error('A diagram pattern is missing its route.');
    for(const [i,arc] of walk.entries()){
      const edge=edgeIndex(arc),road=corridors[edge];
      if(!road?.routes.includes(route))throw Error('A diagram pattern uses an unsupported corridor.');
      service[edge].add(route);
      if(!i)continue;
      const from=walk[i-1],previous=corridors[edgeIndex(from)],node=from>0?previous.b:previous.a;
      if(node!==(arc>0?road.a:road.b))throw Error('A diagram pattern has a discontinuous movement.');
      const a=armFor(from,1),b=armFor(arc,0);
      const pair=armPair(a,b);
      if(!transitions.has(pair))transitions.set(pair,{a:Math.min(a,b),b:Math.max(a,b),routes:new Map()});
      const group=transitions.get(pair).routes;
      if(!group.has(route))group.set(route,[]);
      group.get(route).push({key,from,to:arc});
    }
  }
  for(const [i,road] of corridors.entries()){
    if(!service[i].size)continue;
    for(const [end,node] of [road.a,road.b].entries()){
      if(!incident.has(node))incident.set(node,[]);
      incident.get(node).push(2*i+end);
      anchors.set(node,road.points[end?road.points.length-1:0]);
    }
  }
  return {service,transitions,incident,anchors};
}

function corridorRuns(corridors,{incident,transitions,service}){
  const runs=[],runOf=[],atNode=new Map(),seen=new Set();
  const join=(a,b)=>{
    const x=a>>1,y=b>>1;
    if(x===y||corridors[x].estimate!==corridors[y].estimate||service[x].size!==service[y].size)return false;
    const movement=transitions.get(armPair(a,b));
    return movement?.routes.size===service[x].size&&[...service[x]].every(id=>movement.routes.has(id)&&service[y].has(id));
  };
  const splice=new Map();
  for(const list of incident.values())if(list.length===2&&join(...list)){
    splice.set(list[0],list[1]);splice.set(list[1],list[0]);
  }
  function trace(start){
    const pieces=[],points=[],nodes=[],distances=[0];
    let arm=start;
    while(!seen.has(arm>>1)){
      const index=arm>>1,end=arm%2,road=corridors[index];
      seen.add(index);
      const line=end?road.points.slice().reverse():road.points;
      const distance=measure(line).at(-1);
      distances.push(distances.at(-1)+Math.max(distance,.0001));
      if(!pieces.length)nodes.push(end?road.b:road.a);
      nodes.push(end?road.a:road.b);
      pieces.push({index,end});
      for(const p of line)if(!points.length||length(points.at(-1),p)>EPSILON)points.push(p);
      const following=splice.get(arm^1);
      if(following==null)break;
      arm=following;
    }
    if(points.length===1)points.push(add(points[0],[1,0],.0001));
    const id=runs.length,routes=[...service[start>>1]].sort();
    const run={id,points,nodes,distances,pieces,routes,order:routes.slice(),ends:[start,2*pieces.at(-1).index+(pieces.at(-1).end^1)],
      estimate:!!corridors[start>>1].estimate};
    runs.push(run);
    for(const [index,piece] of pieces.entries()){
      runOf[piece.index]={id,direction:side(piece.end),index};
    }
    for(const [end,node] of [nodes[0],nodes.at(-1)].entries()){
      if(!atNode.has(node))atNode.set(node,[]);
      atNode.get(node).push({run,end,source:run.ends[end]});
    }
  }
  for(const arms of incident.values())for(const arm of arms)if(!seen.has(arm>>1)&&!splice.has(arm))trace(arm);
  for(const arms of incident.values())for(const arm of arms)if(!seen.has(arm>>1))trace(arm);
  return {runs,runOf,atNode};
}

function orderLanes(runs,atNode,transitions,style){
  const armBySource=new Map();
  for(const list of atNode.values())for(const arm of list){
    const {points}=arm.run;
    const a=arm.end?points.at(-1):points[0];
    // Read the branch bearing beyond immediate digitization noise.
    let b=a;
    for(let i=1;i<points.length;i++){
      b=arm.end?points.at(-1-i):points[i];
      if(length(a,b)>.55)break;
    }
    arm.axis=unit(sub(b,a));
    armBySource.set(arm.source,arm);
  }
  const preferences=runs.map(()=>[]);
  for(const list of atNode.values())for(const arm of list){
    for(const other of list){
      if(arm===other)continue;
      const movement=transitions.get(armPair(arm.source,other.source));
      if(!movement)continue;
      const bend=cross(arm.axis,other.axis)*side(arm.end);
      preferences[arm.run.id].push({routes:movement.routes,other,bend,alignment:-side(arm.end)*side(other.end)});
    }
  }
  function cost(ranks,run){
    let loss=0;
    for(const {routes,other,bend,alignment} of preferences[run.id]){
      // Penalize crossing the continuing bank to reach a side branch.
      for(const route of routes.keys()){
        const i=ranks.get(route);
        if(i==null)continue;
        for(const id of run.order)if(!routes.has(id)){
          const rank=ranks.get(id);
          if((i-rank)*bend<0)loss+=Math.abs(bend);
        }
      }
      // Relative rank through the next arm is more important than compactness.
      const continuing=other.run.order.filter(id=>routes.has(id)&&ranks.has(id));
      for(let i=0;i<continuing.length;i++)for(let j=i+1;j<continuing.length;j++)
        if((ranks.get(continuing[j])-ranks.get(continuing[i]))*alignment<0)loss+=2.4;
    }
    return loss;
  }
  for(let sweep=0;sweep<5;sweep++){
    for(const run of (sweep%2?runs.slice().reverse():runs)){
      if(!preferences[run.id].length||run.order.length<2)continue;
      const ranks=new Map(run.order.map((r,i)=>[r,i]));
      let best=cost(ranks,run);
      for(let step=0;step<run.order.length-1;step++){
        const i=sweep%2?run.order.length-2-step:step;
        const a=run.order[i],b=run.order[i+1];
        ranks.set(a,i+1);ranks.set(b,i);
        const next=cost(ranks,run);
        if(next<best-EPSILON){run.order[i]=b;run.order[i+1]=a;best=next;}
        else{ranks.set(a,i);ranks.set(b,i+1);}
      }
    }
  }
  for(const run of runs){
    run.offsets=new Map(run.order.map((id,i)=>[id,(i-(run.order.length-1)/2)*style.pitch]));
    run.half=(run.order.length-1)*style.pitch/2+(style.stroke+style.casing)/2;
  }
  return armBySource;
}

// Angular arm packing assigns each arm a disjoint cross-section on a circle.
// Close source bearings are allowed to separate before a connector is drawn.
function packArms(arms,radius,clearance){
  arms.sort((a,b)=>angle(a.axis)-angle(b.axis)||a.source-b.source);
  if(!radius)return;
  const bearings=arms.map(a=>angle(a.axis));
  for(let pass=0;pass<18;pass++)for(let i=0;i<arms.length;i++){
    const j=(i+1)%arms.length;
    const min=(arms[i].run.half+arms[j].run.half+clearance)/radius;
    const gap=bearings[j]-bearings[i]+(j===0?TAU:0);
    const delta=Math.max(0,min-gap)/2;
    bearings[i]-=delta;bearings[j]+=delta;
  }
  for(const [i,a] of arms.entries())a.axis=[Math.cos(bearings[i]),Math.sin(bearings[i])];
}

function junctions(atNode,anchors,style){
  const regions=new Map();
  for(const [id,arms] of atNode){
    const total=arms.reduce((sum,a)=>sum+2*(a.run.half+style.clearance),0);
    const radius=arms.length===1?0:Math.max(style.pitch*1.8,total/4.45,
      ...arms.map(a=>(a.run.half+style.clearance)*1.38));
    const anchor=anchors.get(id);
    regions.set(id,{id,anchor,position:anchor.slice(),radius,arms});
  }
  return regions;
}

// Preserve grid channel alignment by inserting spacing at axis intervals.
// The busiest row or column sets its local interval. Diagonal sections retain
// common corners and the two axes need not scale equally.
function allocateChannelSpace(runs,regions,style,spacing){
  const gaps=[new Map(),new Map()];
  const indexes=point=>point.map(v=>Math.round(v/spacing));
  const requireGap=(p,q,demand)=>{
    const a=indexes(p),b=indexes(q);
    for(const k of [0,1]){
      const span=Math.abs(a[k]-b[k]);
      if(!span)continue;
      const minimum=demand/span/(a[0]!==b[0]&&a[1]!==b[1]?Math.SQRT2:1);
      const lower=Math.min(a[k],b[k]),upper=Math.max(a[k],b[k]);
      for(let i=lower;i<upper;i++)gaps[k].set(i,Math.max(gaps[k].get(i)??spacing,minimum));
    }
  };
  const byCoordinate=new Map();
  for(const region of regions.values())byCoordinate.set(indexes(region.anchor).join(':'),region);
  for(const region of regions.values()){
    const [x,y]=indexes(region.anchor);
    for(const [dx,dy] of [[1,0],[0,1],[1,1],[-1,1]]){
      const other=byCoordinate.get((x+dx)+':'+(y+dy));
      if(other)requireGap(region.anchor,other.anchor,region.radius+other.radius+style.pitch*2);
    }
  }
  for(const run of runs){
    const a=regions.get(run.nodes[0]),b=regions.get(run.nodes.at(-1));
    if(run.points.length===2)requireGap(a.anchor,b.anchor,a.radius+b.radius+run.half*.8+style.pitch);
  }
  const mapping=gaps.map(map=>{
    const keys=[...map.keys(),0],from=Math.min(...keys),to=Math.max(...keys)+1;
    const coords=new Map([[0,0]]);
    for(let i=0;i<to;i++)coords.set(i+1,coords.get(i)+(map.get(i)??spacing));
    for(let i=-1;i>=from;i--)coords.set(i,coords.get(i+1)-(map.get(i)??spacing));
    return {coords,from,to};
  });
  const project=point=>indexes(point).map((n,k)=>{
    const {coords,from,to}=mapping[k],d=Math.max(from,Math.min(n,to));
    return coords.get(d)+(n-d)*spacing+point[k]-n*spacing;
  });
  for(const region of regions.values()){
    region.position=project(region.anchor);
    for(const arm of region.arms){
      const points=arm.run.points,a=arm.end?points.at(-1):points[0],b=arm.end?points.at(-2):points[1];
      arm.axis=unit(sub(project(b),project(a)));
    }
    packArms(region.arms,region.radius,style.clearance);
  }
  return project;
}

function allocateSpace(runs,regions,style){
  const twoEnds=runs.map(run=>[regions.get(run.nodes[0]),regions.get(run.nodes.at(-1))]);
  const pressure=new Map();
  function cell(p){return p.map(c=>Math.round(c/4));}
  function nearby(a,radius,fn){
    const [x,y]=a;
    for(let i=x-radius;i<=x+radius;i++)for(let j=y-radius;j<=y+radius;j++)fn(i,j);
  }
  for(const region of regions.values())if(region.radius>style.pitch*2.8){
    const [x,y]=cell(region.anchor),weight=Math.min(1.7,region.radius*.29);
    const key=x+':'+y;
    const old=pressure.get(key);
    if(!old||weight>old.weight)pressure.set(key,{pos:[x*4,y*4],weight});
  }
  // Spread clusters before length projection. The bounded Gaussian derivative
  // gives the busiest neighborhoods more area and decays away from them.
  for(const node of regions.values()){
    nearby(cell(node.anchor),4,(x,y)=>{
      const source=pressure.get(x+':'+y);
      if(!source)return;
      const delta=sub(node.anchor,source.pos);
      const span=10;
      const weight=source.weight*.15*Math.exp(-dot(delta,delta)/(span*span));
      node.position=add(node.position,delta,weight);
    });
    node.target=node.position;
  }
  // Prevent neighboring regions from consuming the same space. TwoEnds adds
  // extra lead distance where a drawable corridor connects their boundaries.
  const flat=[...regions.values()];
  for(let sweep=0;sweep<27;sweep++){
    for(const [i,[a,b]] of twoEnds.entries()){
      if(a===b)continue;
      const min=a.radius+b.radius+Math.max(style.pitch*1.5,runs[i].half*1.35);
      pushApart(a,b,min,.43);
    }
    const cells=new Map();
    for(const a of flat){
      const address=cell(a.position);
      if(a.radius>0)nearby(address,2,(x,y)=>{
        for(const b of cells.get(x+':'+y)??[])pushApart(a,b,a.radius+b.radius+style.clearance,.26);
      });
      const key=address.join(':');
      if(a.radius>0){if(!cells.has(key))cells.set(key,[]);cells.get(key).push(a);}
    }
    if(sweep<20)for(const node of flat)node.position=interpolate(node.position,node.target,.09);
  }
  for(const node of flat){
    for(const arm of node.arms){
      const other=twoEnds[arm.run.id][arm.end^1];
      if(other===node)continue;
      const direction=unit(sub(other.position,node.position));
      // Give short, shared approaches a stable bearing between both regions.
      const weight=arm.run.points.length<=2?.94:Math.max(.10,.65-arm.run.distances.at(-1)*.085);
      arm.axis=unit(interpolate(arm.axis,direction,weight));
    }
    packArms(node.arms,node.radius,style.clearance);
  }
}

function pushApart(a,b,min,weight){
  const distance=length(a.position,b.position);
  if(distance>=min)return;
  const vector=distance>EPSILON?sub(b.position,a.position):sub(b.anchor,a.anchor);
  const direction=unit(vector),correction=(min-distance)*weight;
  a.position=add(a.position,direction,-correction);
  b.position=add(b.position,direction,correction);
}

// Two movements on the same circular boundary have to cross if their four
// independent ports alternate. Optimize this count jointly at both ends of
// a corridor, keeping one relative lateral order along its entire length.
function orderJunctionPorts(runs,regions,transitions,style){
  const ports=new Map();
  for(const {arms} of regions.values())for(const [index,arm] of arms.entries()){
    const node=arm.run.nodes[arm.end?arm.run.nodes.length-1:0];
    ports.set(arm.source,{...arm,index,node});
  }
  const movements=new Map(),costs=runs.map(()=>new Set());
  for(const {a,b,routes} of transitions.values()){
    const from=ports.get(a),to=ports.get(b);
    if(!from||!to||from===to)continue;
    if(!movements.has(from.node))movements.set(from.node,[]);
    for(const route of routes.keys())movements.get(from.node).push({from,to,route});
  }
  const ranks=runs.map(run=>new Map(run.order.map((r,i)=>[r,i])));
  function between(a,m,b){
    return a<b?a<m&&m<b:m>a||m<b;
  }
  function position(arm,route){
    // A rank occupies only its arm's boundary interval, even for large banks.
    return arm.index+side(arm.end)*(ranks[arm.run.id].get(route)+1)/(2*(arm.run.order.length+1));
  }
  function loss(pairs){
    let n=0;
    for(const [u,v] of pairs){
      const a=position(u.from,u.route),b=position(u.to,u.route);
      const c=position(v.from,v.route),d=position(v.to,v.route);
      if(between(a,c,b)!==between(a,d,b))n++;
    }
    return n;
  }
  for(const list of movements.values())for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++){
    const a=list[i],b=list[j];
    if(a.route===b.route)continue;
    const pair=[a,b];
    for(const arm of [a.from,a.to])if(arm===b.from||arm===b.to)costs[arm.run.id].add(pair);
  }
  const evaluateOrder=(run,order)=>{const rank=ranks[run.id];order.forEach((r,i)=>rank.set(r,i));return loss(costs[run.id]);};
  if(style.design)for(let sweep=0;sweep<3;sweep++)for(const run of (sweep%2?runs.slice().reverse():runs)){
    const base=run.order;
    if(base.length<2||!costs[run.id].size)continue;
    let best=base,score=evaluateOrder(run,base);
    if(score===0)continue;
    const attempt=order=>{
      const value=evaluateOrder(run,order);
      if(value<score){score=value;best=order.slice();}
    };
    if(base.length<=5){
      const permute=(prefix,rest)=>{
        if(!score)return;
        if(!rest.length){attempt(prefix);return;}
        for(const [i,r] of rest.entries())permute([...prefix,r],rest.filter((_,j)=>j!==i));
      };
      permute([],base);
    }else{
      // Insert across a contiguous bank, allowing changes an adjacent
      // improving move cannot reach. Both end junctions enter the objective.
      for(let i=0;i<base.length&&score;i++)for(const shift of [-4,-2,2,4]){
        const j=i+shift;
        if(j<0||j>=base.length)continue;
        const order=base.slice(),[route]=order.splice(i,1);
        order.splice(j,0,route);attempt(order);
      }
    }
    run.order=best;
    evaluateOrder(run,best);
  }
  for(let sweep=0;sweep<8;sweep++)for(const run of (sweep%2?runs.slice().reverse():runs)){
    const cases=costs[run.id];
    if(!cases.size)continue;
    let previous=loss(cases);
    for(let step=0;step<run.order.length-1;step++){
      const i=sweep%2?run.order.length-2-step:step;
      const a=run.order[i],b=run.order[i+1],rank=ranks[run.id];
      rank.set(a,i+1);rank.set(b,i);
      const value=loss(cases);
      if(value<previous){run.order[i]=b;run.order[i+1]=a;previous=value;}
      else{rank.set(a,i);rank.set(b,i+1);}
    }
  }
  for(const run of runs)run.offsets=new Map(run.order.map((id,i)=>[id,(i-(run.order.length-1)/2)*style.pitch]));
}

function consecutive(points){
  return points.filter((p,i)=>!i||length(points[i-1],p)>EPSILON);
}

// Sample a centerline and its normals together, so all ribbons use the same
// circular center and offsets. Only permit corners with positive inner radius.
function fillet(points,half,style){
  const frames=[],radii=[];
  function push(p,tangent){
    if(!frames.length||length(p,frames.at(-1).p)>EPSILON)frames.push({p,n:normal(tangent)});
  }
  push(points[0],unit(sub(points[1],points[0])));
  for(let i=1;i<points.length-1;i++){
    const a=points[i-1],b=points[i],c=points[i+1],u=unit(sub(b,a)),v=unit(sub(c,b));
    const turn=Math.atan2(cross(u,v),dot(u,v));
    if(Math.abs(turn)<.015){push(b,v);continue;}
    const clearance=Math.min(length(a,b),length(b,c))*.49;
    const factor=Math.tan(Math.abs(turn)/2);
    const radius=Math.min(half+(style.cornerRadius??style.pitch*2),clearance/factor);
    if(radius<half+style.pitch*.10)return {frames:null,corner:i};
    const trim=radius*factor,sign=Math.sign(turn),start=add(b,u,-trim),center=add(start,normal(u),sign*radius);
    const count=Math.ceil(Math.abs(turn)/(.25));
    radii.push(radius);
    for(let j=0;j<=count;j++){
      const theta=angle(u)+turn*j/count,tangent=[Math.cos(theta),Math.sin(theta)];
      push(add(center,normal(tangent),-sign*radius),tangent);
    }
  }
  push(points.at(-1),unit(sub(points.at(-1),points.at(-2))));
  return {frames,radii};
}

function cubic(a,u,b,v,h1,h2){
  const controlA=add(a,u,h1),controlB=add(b,v,-h2);
  const n=Math.max(5,Math.min(18,Math.ceil((length(a,b)+h1+h2)*3)));
  return Array.from({length:n+1},(_,i)=>{
    const t=i/n,j=1-t;
    return [0,1].map(k=>j*j*j*a[k]+3*j*j*t*controlA[k]+3*j*t*t*controlB[k]+t*t*t*b[k]);
  });
}

function runSpine(run,ports,a,b,style,project,spacing){
  const values=measure(run.points),total=values.at(-1),startShift=sub(a.position,a.anchor),endShift=sub(b.position,b.anchor);
  const center=project?run.points.map(project):run.points.map((p,i)=>add(add(p,startShift,1-values[i]/total),endShift,values[i]/total));
  const origin=ports[0].point,dest=ports[1].point,span=length(origin,dest);
  const guide=run.half*.72+style.pitch*.9;
  const required=Math.max(style.pitch*.55,Math.min(guide,span*.22));
  const inner=simplify(center,Math.max(.22,run.half*.72)).slice(1,-1).filter(p=>
    length(p,a.position)>a.radius+required&&length(p,b.position)>b.radius+required);
  const startLead=a.radius||!style.design?add(origin,ports[0].axis,required):origin;
  const endLead=b.radius||!style.design?add(dest,ports[1].axis,required):dest;
  let points=consecutive([origin,startLead,...inner,endLead,dest]);
  if(style.design&&points.length>2){
    const layout=style.design.layout;
    const complexity=Math.max(a.arms.length,b.arms.length,run.routes.length);
    const localBudget=(spacing||2.1)*(complexity<=2?1.17:complexity<=4?.62:.27);
    // Long solitary runs can omit far more incidental road detail than
    // short or congested approaches. Cap the deviation and keep both ports.
    const openRun=run.routes.length===1&&complexity<=2&&span>16;
    const budget=(openRun?Math.max(localBudget,Math.min(6.5,span*.10)):localBudget)*layout.density;
    const course=optimizeSchematic(consecutive([startLead,...inner,endLead]),{
      angularSystem:layout.angularSystem,bendPenalty:layout.bendPenalty,tolerance:budget
    });
    points=consecutive([origin,...course,dest]);
  }
  for(let tries=0;tries<10&&points.length>2;tries++){
    const fitted=fillet(points,run.half,style);
    if(fitted.frames)return {...fitted,relaxed:false};
    // Keep the terminal tangents and remove unbuildable sampling bends first.
    const at=fitted.corner;
    const remove=Math.max(2,Math.min(points.length-3,at));
    if(remove<points.length-2){points=points.filter((_,i)=>i!==remove);continue;}
    break;
  }
  // A relaxed spine still preserves both arm tangents. Its sampled curvature
  // is audited separately, since it does not have a fixed circular radius.
  const [u,v]=ports.map(p=>p.axis);
  const h=Math.max(required,span*.32);
  const curve=cubic(origin,u,dest,[-v[0],-v[1]],h,h);
  return {frames:curve.map((p,i)=>({p,n:normal(i===0?u:i===curve.length-1?[-v[0],-v[1]]:
    unit(sub(curve[i+1],curve[i-1])))})),radii:[],relaxed:true};
}

function slicePath(path,distances,lo,hi){
  function sample(t){
    let l=1,r=distances.length-1;
    while(l<r){const m=(l+r)>>1;if(distances[m]<t)l=m+1;else r=m;}
    const d=distances[l]-distances[l-1];
    return interpolate(path[l-1],path[l],d?Math.max(0,Math.min(1,(t-distances[l-1])/d)):0);
  }
  const points=[sample(lo)];
  for(let i=1;i<path.length-1;i++)if(distances[i]>lo&&distances[i]<hi)points.push(path[i]);
  points.push(sample(hi));
  return consecutive(points);
}

function pathBounds(points){
  const bounds=[Infinity,Infinity,-Infinity,-Infinity];
  for(const [x,y] of points){
    bounds[0]=Math.min(bounds[0],x);bounds[1]=Math.min(bounds[1],y);
    bounds[2]=Math.max(bounds[2],x);bounds[3]=Math.max(bounds[3],y);
  }
  return bounds;
}

export function resolveMovementScene(layout,style=movementStyle,spacing=0){
  const graph=graphOf(layout);
  const {runs,runOf,atNode}=corridorRuns(layout.corridors,graph);
  const armBySource=orderLanes(runs,atNode,graph.transitions,style);
  const regions=junctions(atNode,graph.anchors,style);
  const project=spacing?allocateChannelSpace(runs,regions,style,spacing):null;
  if(!project)allocateSpace(runs,regions,style);
  orderJunctionPorts(runs,regions,graph.transitions,style);
  const lanes=[],joins=[],nodeMarks=new Map(),centers=[],relaxed=[];
  const mark=(node,route,p)=>{
    if(!nodeMarks.has(node))nodeMarks.set(node,new Map());
    const byRoute=nodeMarks.get(node);
    if(!byRoute.has(route))byRoute.set(route,p);
  };
  for(const run of runs){
    const a=regions.get(run.nodes[0]),b=regions.get(run.nodes.at(-1));
    const ports=run.ends.map((source,end)=>{
      const port=armBySource.get(source),region=end?b:a;
      port.point=add(region.position,port.axis,region.radius);
      port.lanes=new Map();
      return port;
    });
    const {frames,radii,relaxed:didRelax}=runSpine(run,ports,a,b,style,project,spacing);
    if(didRelax)relaxed.push(run.id);
    const points=frames.map(f=>f.p),distance=measure(points),total=distance.at(-1);
    const mapDistance=run.distances.map(d=>d/run.distances.at(-1)*total);
    run.radii=radii;
    for(const [id,offset] of run.offsets){
      const path=frames.map(({p,n})=>add(p,n,offset));
      for(const [i,piece] of run.pieces.entries()){
        const lane=slicePath(path,distance,mapDistance[i],mapDistance[i+1]);
        // The screen always reads an original edge in canonical orientation.
        mark(run.nodes[i],id,lane[0]);
        mark(run.nodes[i+1],id,lane.at(-1));
        if(piece.end)lane.reverse();
        lanes.push({id:piece.index+':'+id,segment:piece.index,route:id,points:lane,box:pathBounds(lane),estimate:run.estimate});
      }
      ports[0].lanes.set(id,path[0]);ports[1].lanes.set(id,path.at(-1));
    }
    for(const [i,piece] of run.pieces.entries()){
      const path=slicePath(points,distance,mapDistance[i],mapDistance[i+1]);
      if(piece.end)path.reverse();
      centers[piece.index]=path;
    }
  }
  for(const pair of graph.transitions.values()){
    const a=armBySource.get(pair.a),b=armBySource.get(pair.b);
    if(!a||!b||a===b)continue;
    const bankSpan=style.design?length(a.point,b.point):null;
    for(const [route,patterns] of pair.routes){
      const p=a.lanes.get(route),q=b.lanes.get(route);
      if(!p||!q||length(p,q)<EPSILON)continue;
      const va=[-a.axis[0],-a.axis[1]],vb=b.axis;
      const radius=(bankSpan??length(p,q))*.36;
      const points=cubic(p,va,q,vb,radius,radius);
      joins.push({id:pair.a+':'+pair.b+':'+route,route,points,box:pathBounds(points),patterns});
    }
  }
  const bound=pathBounds(centers.filter(Boolean).flat());
  const routesCovered=new Set(lanes.map(l=>l.route));
  return {lanes,joins,centers,nodeMarks,bounds:bound,diagnostics:{runs:runs.length,junctions:regions.size,
    relaxed,covered:routesCovered.size,uncertifiedEdges:layout.corridors.length-runOf.filter(Boolean).length},
    orders:runs.map(({order,pieces,radii,half})=>({order,pieces,radii,half}))};
}
