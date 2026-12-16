// Local rendering of parallel services. Route offsets are based on the
// compiled graph and remain fixed when a different service is selected.
import {armPairKey,corridorMovements,placeCorridorSlots} from './corridor-slots.mjs';
import {orderJunctionLanes} from './junction-order.mjs';
import {arteriStyle} from './cartographic-style.mjs';
const minus=(a,b)=>[a[0]-b[0],a[1]-b[1]],add=(a,b)=>[a[0]+b[0],a[1]+b[1]];
const times=(a,k)=>[a[0]*k,a[1]*k],mid=(a,b)=>times(add(a,b),.5);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1],cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const perp=p=>[-p[1],p[0]],length=p=>Math.hypot(...p);
const unit=p=>{const n=length(p);return n>1e-6?times(p,1/n):[0,0];};
const between=(a,b,t)=>add(a,times(minus(b,a),t));
const positions=new WeakMap();
const index=(i,end)=>i*2+end;

function join(a,b){
  const v=a.out,w=b.out,n=cross(v,w);
  const avg=mid(a.offset,b.offset);
  if(Math.abs(n)<.18)return avg;
  const m=add(a.offset,times(v,cross(minus(b.offset,a.offset),w)/n));
  return length(minus(m,avg))<2.2?m:avg;
}

export function lanePlan(layout,mode='detailed',fullSpacing=false,orderRuns=false){
  let cache=positions.get(layout);
  if(!cache)positions.set(layout,cache=new Map());
  const key=mode+(fullSpacing?"-local":"")+(orderRuns?"-ordered":"");
  if(cache.has(key))return cache.get(key);
  const nodes=new Map(),pairs=new Map(),signs=new Int8Array(layout.corridors.length),rows=[];
  const production=layout.engine==='arteri-default';
  const movement=mode==='detailed'||production?corridorMovements(layout).pairs:new Map();
  const saved=layout.laneSlots?.[mode];
  for(const [i,c] of layout.corridors.entries()){
    const p=c.points,j=p.length-1;
    const a=unit(minus(p[1],p[0])),b=unit(minus(p[j-1],p[j]));
    const groups=c.lanes?.[mode]??c.routes.map(r=>[r]);
    const slots=new Map(groups.flatMap((ids,slot)=>ids.map(r=>[r,slot])));
    rows.push({a,b,groups,slots,routes:c.routes,n:[c.a,c.b],bias:0});
    for(const [end,node,out] of [[0,c.a,a],[1,c.b,b]]){
      if(node==null)continue;
      let arms=nodes.get(node);if(!arms)nodes.set(node,arms=[]);
      arms.push({i,end,out,routes:c.routes,key:index(i,end)});
    }
  }
  for(const arms of nodes.values()){
    const choices=[];
    for(let i=0;i<arms.length;i++)for(let j=i+1;j<arms.length;j++){
      const a=arms[i],b=arms[j],facing=-dot(a.out,b.out),shared=a.routes.filter(r=>b.routes.includes(r)).length;
      const confirms=movement.get(armPairKey(a.key,b.key))?.size||0;
      if(a.i!==b.i&&shared&&(arms.length===2||facing>.12||confirms&&facing>-.20)){
        const score=mode==='detailed'?Math.min(shared,4)+Math.min(confirms,4)*1.42+facing*3.4:shared*2+facing;
        choices.push({a,b,score});
      }
    }
    choices.sort((a,b)=>b.score-a.score);
    for(const {a,b} of choices)if(!pairs.has(a.key)&&!pairs.has(b.key)){pairs.set(a.key,b);pairs.set(b.key,a);}
  }
  const relative=(i,r)=>signs[i]*(rows[i].slots.get(r)-(rows[i].groups.length-1)/2);
  const orient=(i)=>{
    if(signs[i])return;
    signs[i]=1;
    const q=[i];
    for(let j=0;j<q.length;j++)for(const end of [0,1]){
      const a=q[j],b=pairs.get(index(a,end));if(!b||signs[b.i])continue;
      signs[b.i]=signs[a]*(end===b.end?-1:1);
      const shared=b.routes.filter(r=>rows[a].slots.has(r));
      const delta=shared.map(r=>relative(a,r)+rows[a].bias-relative(b.i,r)).sort((x,y)=>x-y);
      const half=(delta[Math.floor(delta.length/2)]+delta[Math.floor((delta.length-1)/2)])/2;
      const through=-dot(end?rows[a].b:rows[a].a,b.out);
      if(through>.68&&shared.length>=Math.min(rows[a].routes.length,b.routes.length)*.58)
        rows[b.i].bias=Math.max(-2,Math.min(2,half));
      q.push(b.i);
    }
  };
  // A consistent order is carried through adjacent pieces of the same bundle.
  const priority=layout.corridors.map((c,i)=>[i,c.routes.length]).sort((a,b)=>b[1]-a[1]);
  if(saved)for(const [i,row] of rows.entries())row.fixed=new Map(row.routes.map((r,j)=>[r,saved[i][j]]));
  else if(mode==='detailed')placeCorridorSlots(rows,pairs,nodes,movement,fullSpacing||production);
  else for(const [i] of priority)orient(i);
  const bundle=production;
  const junctions=!saved&&mode==='detailed'&&(orderRuns||fullSpacing&&!bundle)?orderJunctionLanes(rows,nodes,pairs,movement):null;
  const slot=(i,r)=>rows[i].fixed?.get(r)??(relative(i,r)+rows[i].bias);
  const ports=new Map();
  for(const [node,arms] of nodes){
    const byRoute=new Map();
    for(const a of arms)for(const r of a.routes){
      let group=byRoute.get(r);if(!group)byRoute.set(r,group=[]);
      group.push({...a,offset:times(perp(a.out),(a.end?-1:1)*slot(a.i,r))});
    }
    const fixed=new Map();
    for(const [r,arms] of byRoute){
      let best=null,score=-Infinity;
      for(let i=0;i<arms.length;i++)for(let j=i+1;j<arms.length;j++){
        const a=arms[i],b=arms[j],continued=pairs.get(a.key)?.key===b.key;
        const confirmed=movement.get(armPairKey(a.key,b.key))?.has(r);
        const s=-dot(a.out,b.out)+(continued?3:0)+(confirmed?1.4:0);
        if(s>score){score=s;best=[a,b];}
      }
      fixed.set(r,{offset:best?join(...best):arms[0].offset,
        axis:best?.[0].out||arms[0].out,arms,through:best,degree:nodes.get(node).length});
    }
    ports.set(node,fixed);
  }
  const span=bundle?rows.map((row,i)=>Math.max(0,...row.routes.map(route=>Math.abs(slot(i,route))))):null;
  const boarding=new Set(layout.stops?.flatMap(s=>s.stations?.map(p=>p.node)??[])??[]);
  const result={rows,ports,slot,junctions,bundle,production,span,boarding,movement};
  cache.set(key,result);return result;
}

export function laneReserves(layout){
  return lanePlan(layout,'detailed',true).rows.map(row=>row.bankWidth??row.groups.length);
}

export function compileLaneSlots(layout){
  const detailed=lanePlan(layout,'detailed',true,true);
  const compact=lanePlan(layout,'compact',true);
  const slots={detailed:[],compact:[]};
  for(const [i,road] of layout.corridors.entries()){
    slots.detailed.push(road.routes.map(route=>detailed.slot(i,route)));
    slots.compact.push(road.routes.map(route=>compact.slot(i,route)));
  }
  return {slots,junctions:detailed.junctions};
}

// All lanes of a turn share a center and angular samples. Limit the
// radius using both incident legs and keep the innermost ribbon positive.
export function ribbonTurn(a,p,b,offset,gap,span,compress=false,audit=null){
  const enter=unit(minus(p,a)),leave=unit(minus(b,p));
  const angle=Math.atan2(cross(enter,leave),dot(enter,leave));
  if(Math.abs(angle)<.12||Math.abs(angle)>2.76)return null;
  const tan=Math.tan(Math.abs(angle)/2),sign=Math.sign(angle);
  const room=.40*Math.min(length(minus(p,a)),length(minus(b,p)))/tan;
  const radius=Math.min(room,Math.max(gap*arteriStyle.turnRadiusInPitches,span+gap*1.55));
  if(radius<=span+gap*.25&&!compress)return null;
  const tangent=add(p,times(enter,-radius*tan)),n=perp(enter);
  const center=add(tangent,times(n,sign*radius));
  const alpha=Math.atan2(-sign*n[1],-sign*n[0]),count=Math.ceil(Math.abs(angle)/.24);
  const budget=Math.min(1,radius*.70/(span||1));
  const localOffset=radius<=span+gap*.25?offset*budget:offset;
  const inside=radius-sign*localOffset;
  audit?.({angle,room,radius,span,offset,localOffset,innerRadius:inside,compressed:localOffset!==offset});
  return Array.from({length:count+1},(_,i)=>{
    const at=alpha+angle*i/count;
    return [center[0]+Math.cos(at)*inside,center[1]+Math.sin(at)*inside];
  });
}

export function lanePoints(plan,i,route,points,gap,audit=null){
  const row=plan.rows[i],offset=plan.slot(i,route)*gap;
  const start=plan.ports.get(row.n[0])?.get(route),end=plan.ports.get(row.n[1])?.get(route);
  if(!plan.bundle&&!offset&&!length(start?.offset||[0,0])&&!length(end?.offset||[0,0]))return points;
  const p=points,last=p.length-1,n=[];
  for(let j=1;j<p.length;j++)n.push(perp(unit(minus(p[j],p[j-1]))));
  const port=(end,port,point,other,normal)=>{
    const node=row.n[end];
    if(!plan.production||!port?.through||plan.boarding.has(node)){
      const shift=port?times(port.offset,gap):times(normal,offset);
      audit?.({kind:'port',end,node,point,shift,lead:0,boarding:plan.boarding.has(node),arms:port?.through?.map(a=>a.key)});
      return add(point,shift);
    }
    const arm=index(i,end);
    const continues=port.arms.some(a=>a.key!==arm&&plan.movement.get(armPairKey(arm,a.key))?.has(route));
    if(!continues){
      const shift=times(normal,offset);
      audit?.({kind:'port',end,node,point,shift,lead:0,boarding:false,arms:port.through.map(a=>a.key)});
      return add(point,shift);
    }
    const lead=Math.min(length(minus(other,point))*.28,gap*(arteriStyle.portMarginInPitches+plan.span[i]*.58));
    const shift=times(normal,offset),approach=times(unit(minus(other,point)),lead);
    audit?.({kind:'port',end,node,point,shift,lead,approach,boarding:false,arms:port.through.map(a=>a.key)});
    return add(add(point,approach),shift);
  };
  const output=[port(0,start,p[0],p[1],n[0])];
  const padding=(p,q,port,delta)=>{
    const room=(plan.bundle||plan.junctions)&&port.degree>2?Math.max(13,Math.min(64,gap*(1.6+delta*1.75))):13;
    return Math.min(.44,room/(length(minus(q,p))||1));
  };
  const startDelta=length(minus(start?.offset||[0,0],times(n[0],plan.slot(i,route))));
  const endDelta=length(minus(end?.offset||[0,0],times(n.at(-1),plan.slot(i,route))));
  if(start&&startDelta>.14&&(!plan.production||plan.boarding.has(row.n[0])))output.push(add(between(p[0],p[1],padding(p[0],p[1],start,startDelta)),times(n[0],offset)));
  for(let j=1;j<last;j++){
    const curve=plan.bundle?ribbonTurn(p[j-1],p[j],p[j+1],offset,gap,plan.span[i]*gap,plan.production,audit?(record=>audit({kind:'turn',vertex:j,...record})):null):null;
    if(curve){output.push(...curve);continue;}
    const blend=unit(add(n[j-1],n[j]));
    const shift=times(blend,offset/Math.max(.43,dot(blend,n[j])));
    audit?.({kind:'join-fallback',vertex:j,shift,offset});
    output.push(add(p[j],shift));
  }
  if(end&&endDelta>.14&&(!plan.production||plan.boarding.has(row.n[1])))output.push(add(between(p[last],p[last-1],padding(p[last],p[last-1],end,endDelta)),times(n.at(-1),offset)));
  output.push(port(1,end,p[last],p[last-1],n.at(-1)));
  return output.filter((p,i)=>!i||length(minus(p,output[i-1]))>.003);
}

function direction(bearings,port){
  if(!bearings?.length)return null;
  // Different trip patterns can serve the same physical platform in both
  // directions. Mark those with a dot rather than guessing from a route code.
  const v=bearings[0];if(bearings.some(w=>dot(v,w)<-.23))return null;
  let best=null,s=0;
  for(const {out} of port?.arms||[]){
    const d=dot(v,out);if(Math.abs(d)>s){s=Math.abs(d);best=times(out,Math.sign(d));}
  }
  return s>.23?best:v;
}

export function localMarks(layout,plan,xform,gap,visible,w=Infinity,h=Infinity,endpoints=null){
  const marks=[],bins=new Map(),buckets=[];
  const cell=10;
  for(const n of layout.stops){
    const stations=n.stations||[];let dirs;
    for(const station of stations.length?stations:[{pos:n.pos,routes:n.routes}]){
      const center=xform(station.pos);
      const margin=34+station.routes.length*gap;
      if(center[0]<-margin||center[1]<-margin||center[0]>w+margin||center[1]>h+margin)continue;
      dirs??=new Map(n.bearings||[]);
      for(const r of station.routes){
        if(!visible(r))continue;
        const port=plan.ports.get(station.node)?.get(r);
        const drawn=endpoints?.get(station.node)?.get(r),arrow=direction(dirs.get(r),port);
        const candidates=drawn?.sides??[];
        const rail=arrow?candidates.filter(t=>dot(arrow,t.dir)>.35).sort((a,b)=>dot(arrow,b.dir)-dot(arrow,a.dir)||b.priority-a.priority)[0]:candidates[0];
        const p=rail?.point??drawn?.point??(port?add(center,times(port.offset,gap)):center);
        const m={node:n,p,route:r,arrow:rail&&arrow?rail.dir:arrow,central:!rail&&drawn?.central,
          axis:rail?.dir||port?.axis||arrow||[1,0],port};
        marks.push(m);
        // Separate nearby calls that were anchored to an identical diagram
        // position. Keep the glyphs on their own service stroke.
        const x=Math.floor(p[0]/cell),y=Math.floor(p[1]/cell),hash=(x,y)=>r+'|'+x+'|'+y;
        let bucket=null,best=8;
        for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)for(const b of bins.get(hash(x+i,y+j))||[]){
          const d=minus(p,b.p),s=length(d);
          if(s<best&&Math.abs(cross(d,b.axis))<2.3&&Math.abs(dot(b.axis,m.axis))>.64){bucket=b;best=s;}
        }
        if(!bucket){
          bucket={p,axis:m.axis,list:[]};buckets.push(bucket);
          const key=hash(x,y),list=bins.get(key)||[];list.push(bucket);bins.set(key,list);
        }
        bucket.list.push(m);
      }
    }
  }
  for(const {list,axis,p} of buckets){
    if(list.length<2)continue;
    list.sort((a,b)=>dot(minus(a.p,b.p),axis)||dot(a.arrow||[0,0],axis)-dot(b.arrow||[0,0],axis)||a.node.id-b.node.id);
    const center=list.reduce((a,m)=>a+dot(minus(m.p,p),axis),0)/list.length;
    for(let i=0;i<list.length;i++){
      const m=list[i],d=center+(i-(list.length-1)/2)*10-dot(minus(m.p,p),axis);
      const way=m.port?.arms.reduce((best,a)=>dot(a.out,times(axis,Math.sign(d)))>(best?dot(best.out,times(axis,Math.sign(d))):.28)?a:best,null);
      m.p=add(m.p,times(way?.out||times(axis,Math.sign(d)),Math.abs(d)));
    }
  }
  return marks;
}

export function boardingTriangle(p,axis,r){
  const tip=times(axis,r*1.29),base=times(axis,-r*.77),side=times(perp(axis),r*.88);
  return [add(p,tip),add(p,add(base,side)),add(p,minus(base,side))];
}

// A signed track is measured relative to actual travel rather than the
// arbitrary order of the two stored vertices. Side platforms can be
// staggered independently of the dedicated line between them.
const railOffset=(d,sign,gap)=>times(perp(d),-sign*gap);
const sideCache=new WeakMap();
export function boardingTracks(layout){
  let track=sideCache.get(layout);if(track)return track;
  const at=new Map(),ends=new Map(),rows=new Map();
  for(const [i,c] of layout.corridors.entries()){
    const s=c.lanes?.side;if(!s)continue;
    rows.set(i,s);const p=c.points,last=p.length-1;
    for(const [end,node,v] of [[0,c.a,minus(p[1],p[0])],[1,c.b,minus(p[last],p[last-1])]]){
      const d=unit(v);
      for(const [sign,ids] of [[1,s.forward],[-1,s.reverse]]){
        let a=at.get(node);if(!a)at.set(node,a=[]);
        a.push({i,end,key:i*4+end*2+Number(sign<0),out:times(d,end?-1:1),along:times(d,sign),
          sign,ids,offset:railOffset(d,sign,1),depart:end===Number(sign<0)});
      }
    }
  }
  for(const all of at.values())for(const a of all){
    const other=all.filter(b=>a.i!==b.i&&a.depart!==b.depart&&dot(a.along,b.along)>.14&&a.ids.some(r=>b.ids.includes(r)))
      .sort((b,c)=>dot(a.along,c.along)-dot(a.along,b.along)||b.i-c.i)[0];
    ends.set(a.key,{...a,join:other?join(a,other):null});
  }
  track={rows,ends};sideCache.set(layout,track);return track;
}
export function boardingTrackPoints(track,plan,i,ids,sign,points,gap){
  const rails=track.rows.get(i);
  if(sign===0&&rails.main.length>1)return lanePoints(plan,i,ids[0],points,gap);
  const extent=rails.main.reduce((k,id)=>Math.max(k,Math.abs(plan.slot(i,id))),0);
  const railGap=Math.max(8.2,gap*1.52,gap*(extent+1.3)),last=points.length-1,nodes=plan.rows[i].n;
  const output=[],get=end=>track.ends.get(i*4+end*2+Number(sign<0));
  for(let j=0;j<points.length;j++){
    const p=points[j],a=j>0&&unit(minus(p,points[j-1])),b=j<last&&unit(minus(points[j+1],p));
    if(a&&b){
      const n=unit(add(a,b));
      output.push(add(p,railOffset(n,sign,railGap/Math.max(.57,dot(n,b)))));
      continue;
    }
    const end=Number(j===last),rail=get(end),d=a||b;
    const main=sign===0,all=plan.ports.get(nodes[end])?.get(ids[0]);
    const onSides=all?.arms.some(q=>q.i!==i&&track.rows.get(q.i)?.main.includes(ids[0]));
    const off=main?(onSides?[0,0]:null):rail?.join?times(rail.join,railGap):null;
    let pos=off&&add(p,off);
    if(!pos){
      const plain=plan.ports.get(nodes[end])?.get(ids[0]);
      const continues=plain?.arms.some(q=>q.i!==i&&!track.rows.has(q.i));
      pos=add(p,continues?times(plain.offset,gap):railOffset(d,sign,railGap));
      if(continues){
        const step=Math.min(.42,11/(length(minus(points[end?j-1:j+1],p))||1));
        const elbow=add(between(p,points[end?j-1:j+1],step),railOffset(d,sign,railGap));
        if(end)output.push(elbow);else{output.push(pos,elbow);continue;}
      }
    }
    output.push(pos);
  }
  return output;
}
