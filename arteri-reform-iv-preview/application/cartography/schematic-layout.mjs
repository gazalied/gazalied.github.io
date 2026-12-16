// The diagram has its own coordinates. Keep the source shapes and ordered
// stops unchanged; these passes choose axes and boarding directions only.
const TAU45=Math.PI/4;
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b));
const minus=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const normal=([x,y])=>[-y,x];
const unit=([x,y])=>{const l=Math.hypot(x,y);return l>0.01?[x/l,y/l]:null;};
const axes=[[1,0],[Math.SQRT1_2,Math.SQRT1_2],[0,1],[-Math.SQRT1_2,Math.SQRT1_2],[-1,0],[-Math.SQRT1_2,-Math.SQRT1_2],[0,-1],[Math.SQRT1_2,-Math.SQRT1_2]];

// A stop pattern can continue across a change of bundle membership.
// Find straight axes on long orderly sections of actual services before
// the more local through-edge pass. This also joins the two diagram sides
// of a corridor without merging boarding points or changing any trips.
function serviceAxes(vertices,graph,step){
  const byRoute=new Map(),guides=[],axesDone=new Map(),evidence=new Map(),degree=new Map(),minSpan=Math.max(1730,38*step);
  for(const e of graph.edges){
    if(e.estimate)continue;
    for(const id of [e.a,e.b])degree.set(id,Math.max(degree.get(id)||0,e.routes.length));
    for(const r of e.routes){
      let net=byRoute.get(r);if(!net)byRoute.set(r,net=new Map());
      for(const [u,v] of [[e.a,e.b],[e.b,e.a]]){
        let adj=net.get(u);if(!adj)net.set(u,adj=[]);adj.push(v);
      }
    }
  }
  const idFor=(s,r)=>graph.marks.get(s)?.anchors.find(a=>a.r===r)?.node;
  const axisOf=v=>{
    const angle=Math.atan2(v[1],v[0]);
    const short=Math.min(Math.abs(v[0]),Math.abs(v[1])),long=Math.max(Math.abs(v[0]),Math.abs(v[1]));
    if(short<.48*long)return (2*Math.round(angle/(2*TAU45))+8)%8;
    return (Math.round(angle/TAU45)+8)%8;
  };
  const routeStations=new Map();
  for(const [r,runs] of graph.calls){
    const sites=new Set();routeStations.set(r,sites);
    for(const list of runs)for(let i=0;i<list.length;i++){
      const id=idFor(list[i],r);if(id==null)continue;
      sites.add(id);
      const a=vertices[idFor(list[i-1],r)],b=vertices[idFor(list[i+1],r)],v=vertices[id];
      if(!a||!b||dist(a,b)<step*2)continue;
      const left=unit(minus(v,a)),right=unit(minus(b,v));
      if(!left||!right||dot(left,right)<.46)continue;
      const z=axisOf(minus(b,a))%4;
      let directions=evidence.get(id);if(!directions)evidence.set(id,directions=[new Set(),new Set(),new Set(),new Set()]);
      directions[z].add(r);
    }
  }
  const fits=(id,orientation)=>{
    const row=evidence.get(id);if(!row)return true;
    const n=row[orientation%4].size,opposite=row[(orientation+2)%4].size;
    return opposite<2||n>=opposite*.67;
  };
  for(const [r,runs] of graph.calls)for(const list of runs){
    const ids=list.map(s=>idFor(s,r));
    for(let i=0;i<ids.length-3;i++){
      const a=vertices[ids[i]];if(!a)continue;
      for(let j=ids.length-1;j>=i+3;j--){
        const b=vertices[ids[j]];if(!b)continue;
        const v=minus(b,a),z=axisOf(v),u=axes[z],n=normal(u),length=dot(v,u);
        if(length<minSpan||Math.abs(dot(v,n))>length*(z%2?.20:.31))continue;
        const visits=[];
        let t0=0,y0=0,span=0,back=0,minY=0,maxY=0,ok=true;
        for(let k=i;k<=j;k++){
          const p=vertices[ids[k]];if(!p||!fits(ids[k],z)){ok=false;break;}
          const d=minus(p,a),t=dot(d,u),y=dot(d,n);
          if(k>i&&Math.abs(y-y0)>Math.max(165,Math.abs(t-t0)*1.25)){ok=false;break;}
          if(t<t0)back+=t0-t;
          span+=Math.hypot(t-t0,y-y0);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
          visits.push({id:ids[k],t,y});t0=t;y0=y;
        }
        if(!ok||length<span*.83||back>Math.max(45,length*.025)||maxY-minY>Math.min(420,length*.16))continue;
        const unique=new Set(visits.map(s=>s.id));if(unique.size<4)continue;
        const sum=visits.reduce((s,{y})=>s+y,0),axis=sum/visits.length;
        const support=visits.reduce((sum,{id})=>sum+Math.log1p((degree.get(id)||1)-1),0)/visits.length;
        guides.push({r,a,z,u,n,length,visits,axis,score:length*(1+.16*Math.log(unique.size)+.6*support)*(z%2?.92:1)});
        break;
      }
    }
  }
  const compareVisits=(a,b)=>{
    for(let i=0;i<Math.min(a.length,b.length);i++)if(a[i].id!==b[i].id)return a[i].id-b[i].id;
    return a.length-b.length;
  };
  guides.sort((a,b)=>b.score-a.score||a.visits[0].id-b.visits[0].id||a.visits.at(-1).id-b.visits.at(-1).id||
    (graph.routeOrder?.get(a.r)??0)-(graph.routeOrder?.get(b.r)??0)||compareVisits(a.visits,b.visits));
  let placed=0;
  for(const {r,a,z,u,n,length,visits,axis:preferred} of guides){
    const overlap=visits.filter(v=>axesDone.has(v.id));
    let axis=preferred;
    if(overlap.length){
      const coords=overlap.map(({id})=>dot(minus(axesDone.get(id),a),n));
      if(Math.max(...coords)-Math.min(...coords)>.2)continue;
      axis=coords[0];
      if(Math.abs(axis-preferred)>Math.min(410,length*.145))continue;
    }
    if(overlap.length===visits.length)continue;
    const ordered=visits.slice().sort((a,b)=>a.t-b.t);
    const near=new Set(visits.map(s=>s.id)),q=[...near],net=byRoute.get(r);
    if(!net)continue;
    const buffer=Math.max(step*2.1,77),width=Math.min(275,Math.max(115,length*.07));
    const qualifies=id=>{
      if(!fits(id,z))return false;
      const locked=axesDone.get(id);if(locked&&Math.abs(dot(minus(locked,a),n)-axis)>.2)return false;
      const v=minus(vertices[id],a),t=dot(v,u),y=dot(v,n);
      if(t< -buffer||t>length+buffer)return false;
      let i=1,j=ordered.length-1;
      while(i<j){const mid=(i+j)>>>1;if(ordered[mid].t<t)i=mid+1;else j=mid;}
      const [l,h]=[ordered[i-1],ordered[i]];
      const f=clamp((t-l.t)/(h.t-l.t||1),0,1);
      return Math.abs(y-l.y-(h.y-l.y)*f)<width;
    };
    // Reverse runs can have their own parallel vertices and platforms.
    // Evidence must come from this route and stay close to its through strip.
    for(const id of routeStations.get(r)||[])if(!near.has(id)&&qualifies(id)){near.add(id);q.push(id);}
    for(let i=0;i<q.length;i++)for(const id of net.get(q[i])||[]){
      if(near.has(id)||!qualifies(id))continue;
      const locked=axesDone.get(id);
      if(locked&&Math.abs(dot(minus(locked,a),n)-axis)>.2)continue;
      near.add(id);q.push(id);
    }
    let count=0;
    for(const id of near){
      if(axesDone.has(id))continue;
      const point=vertices[id],shift=axis-dot(minus(point,a),n);
      axesDone.set(id,[point[0]+n[0]*shift,point[1]+n[1]*shift]);count++;
    }
    if(count)placed++;
  }
  return {assigned:axesDone,placed};
}

// Slide a window along each continuous through path, and consider its
// longest credible straight runs before resolving competing constraints.
// A bend, reversal, or abrupt lateral detour can end a run; a stop cannot.
export function alignThroughRuns(vertices,chains,graph,step){
  const {edges}=graph;
  const guides=[],minSpan=Math.max(400,10*step),pitch=Math.max(100,3*step);
  for(const {ids,legs} of chains){
    if(ids.length<4||ids[0]===ids.at(-1))continue;
    const sample=[0],walk=[0],load=[0];
    let far=0;
    for(let i=1;i<ids.length;i++){
      const l=dist(vertices[ids[i]],vertices[ids[i-1]]);
      walk.push(walk.at(-1)+l);
      load.push(load.at(-1)+l*Math.log1p(legs[i-1].routes.length-1));
      if(walk[i]-far>=pitch||i===ids.length-1){sample.push(i);far=walk[i];}
    }
    for(let l=0;l<sample.length-1;l++){
      const i=sample[l],a=vertices[ids[i]];
      const limit=Math.min(sample.length-1,l+130);
      for(let r=limit;r>l;r--){
        const j=sample[r],span=walk[j]-walk[i];
        if(span<minSpan)break;
        const b=vertices[ids[j]],v=minus(b,a),angle=Math.atan2(v[1],v[0]),z=(Math.round(angle/TAU45)+8)%8;
        const u=axes[z],n=normal(u),length=dot(v,u);
        if(length<span*.79||Math.abs(dot(v,n))>length*(z%2?.20:.34))continue;
        const width=Math.max(53,Math.min(450,length*(z%2?.102:.145)));
        let low=Infinity,high=-Infinity,total=0,rev=0,turn=0,hard=0,last=0,lastSide=0,used=0;
        for(let k=i;k<=j;k++){
          const delta=minus(vertices[ids[k]],a),t=dot(delta,u),side=dot(delta,n),forward=t-last,cross=side-lastSide;
          if(k>i){
            if(forward<0)rev-=forward;
            if(Math.abs(cross)>Math.max(6,Math.abs(forward)*1.55))turn+=Math.abs(cross);else turn=0;
            hard=Math.max(hard,turn);
          }
          last=t;lastSide=side;low=Math.min(low,side);high=Math.max(high,side);
          const weight=(k===i||k===j)?0.5:1;total+=side*weight;used+=weight;
        }
        if(high-low>width||rev>Math.max(46,length*.037)||hard>Math.max(94,Math.min(210,length*.085)))continue;
        guides.push({ids,i,j,a,u,n,axis:total/used,score:length*(1+.35*(load[j]-load[i])/span)*(z%2?.92:1.08)});
        break;
      }
    }
  }
  guides.sort((a,b)=>b.score-a.score||a.ids[a.i]-b.ids[b.i]||a.ids[a.j]-b.ids[b.j]);
  const {assigned,placed}=serviceAxes(vertices,graph,step);
  let aligned=placed;
  for(const {ids,i,j,a,u,n,axis} of guides){
    // Preserve the strongest axis at places where two through paths cross.
    // A compatible existing axis can extend; a conflicting one ends the run.
    let start=i,locked=0;
    for(let k=i;k<=j+1;k++){
      const id=ids[k],prior=k<=j?assigned.get(id):null;
      const incompatible=prior&&Math.abs(dot(minus(prior,a),n)-axis)>0.05;
      const shift=k<=j?Math.abs(dot(minus(vertices[id],a),n)-axis):0;
      if(k<=j&&!incompatible&&shift<=205){if(prior)locked++;continue;}
      if(k-start>=3&&k-start>locked&&dist(vertices[ids[start]],vertices[ids[k-1]])>=minSpan*.82){
        let last=-Infinity;const positions=[];let ok=true;
        for(let h=start;h<k;h++){
          const key=ids[h],p=vertices[key],delta=minus(p,a),t=dot(delta,u),s=dot(delta,n);
          if(t<last-Math.max(7,step*.26)){ok=false;break;}
          const q=Math.max(t,last+.03);last=q;
          positions.push([key,[p[0]+n[0]*(axis-s)+u[0]*(q-t),p[1]+n[1]*(axis-s)+u[1]*(q-t)]]);
        }
        if(ok){for(const [id,p] of positions)if(!assigned.has(id))assigned.set(id,p);aligned++;}
      }
      start=k+1;locked=0;
    }
  }
  // Transfer the displacement to nearby connected approaches. A crossing
  // without a shared graph node does not become a transfer.
  const neighbors=new Map();
  for(const {a,b} of edges)for(const [x,y] of [[a,b],[b,a]]){
    let list=neighbors.get(x);if(!list)neighbors.set(x,list=[]);
    list.push([y,1/Math.max(step*.65,dist(vertices[x],vertices[y]))]);
  }
  let deltas=vertices.map((p,i)=>assigned.has(i)?minus(assigned.get(i),p):[0,0]);
  for(let pass=0;pass<12;pass++){
    const next=deltas.slice();
    for(const [i,near] of neighbors)if(!assigned.has(i)){
      let x=0,y=0,k=0;
      for(const [j,w] of near){const [a,b]=deltas[j];x+=w*a;y+=w*b;k+=w;}
      if(k)next[i]=[x/k*.87,y/k*.87];
    }
    deltas=next;
  }
  return {positions:vertices.map((p,i)=>assigned.get(i)||[p[0]+deltas[i][0],p[1]+deltas[i][1]]),aligned};
}

// Match calls monotonically along their own trip shape. Closely spaced
// outbound and inbound platforms can otherwise snap to the same road sample.
export function matchCalls(points,ids,raw){
  const n=points.length,parents=[];
  let last=new Float64Array(n);
  for(const id of ids){
    const [x,y]=raw.get(id);const row=new Float64Array(n),parent=new Int32Array(n);
    let best=Infinity,k=0;
    for(let i=0;i<n;i++){
      if(last[i]<best){best=last[i];k=i;}
      const [a,b]=points[i];row[i]=best+(a-x)**2+(b-y)**2;parent[i]=k;
    }
    parents.push(parent);last=row;
  }
  let end=0;
  for(let i=1;i<last.length;i++)if(last[i]<last[end])end=i;
  const out=new Int32Array(ids.length);
  for(let i=ids.length-1;i>=0;i--){out[i]=end;end=parents[i][end];}
  return out;
}
export function boardingBearings(feed,positions,geoms,selected){
  const raw=new Map(positions.map(s=>[s.stopIds[0],s.raw]));
  const shapes=new Map(geoms.filter(g=>g.key&&g.source).map(g=>[g.key,g.points]));
  const found=new Map();
  for(const p of feed.patterns){
    if(!selected.has(p.route))continue;
    const ids=p.stops.filter(id=>raw.has(id));
    if(ids.length<2)continue;
    const tracks=(p.shapeKeys||[]).map(k=>shapes.get(k)).filter(Boolean);
    for(const pts of tracks.length?tracks:[null]){
      const matches=pts&&matchCalls(pts,ids,raw);
      for(let i=0;i<ids.length;i++){
        const id=ids[i],a=ids[i-1],b=ids[i+1],point=raw.get(id);
        const next=b&&unit(minus(raw.get(b),point)),prev=a&&unit(minus(point,raw.get(a)));
        const guess=prev&&next?unit([prev[0]+next[0],prev[1]+next[1]])||next:next||prev;
        let v=guess;
        if(pts){
          const k=matches[i];
          // Use the side of the trip that leaves this stop, or the approach
          // at a terminus. Ties are resolved by the actual stop sequence.
          const j=Math.min(pts.length-1,k+1),h=Math.max(0,k-1);
          const track=unit(minus(pts[b?j:k],pts[b?k:h]))||unit(minus(pts[j],pts[h]));
          if(track&&dist(pts[k],point)<125)v=track;
        }
        if(!v)continue;
        let byRoute=found.get(id);if(!byRoute)found.set(id,byRoute=new Map());
        let list=byRoute.get(p.route);if(!list)byRoute.set(p.route,list=[]);
        const similar=list.find(c=>c.v[0]*v[0]+c.v[1]*v[1]>.64);
        if(similar){similar.v=unit([similar.v[0]*similar.n+v[0],similar.v[1]*similar.n+v[1]]);similar.n++;}
        else list.push({v,n:1});
      }
    }
  }
  return new Map([...found].map(([id,rs])=>[id,[...rs].map(([r,vs])=>[r,vs.map(s=>s.v)])]));
}
