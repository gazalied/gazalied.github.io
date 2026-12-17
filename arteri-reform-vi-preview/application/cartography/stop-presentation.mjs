import {displayStopName} from '../app/display-names.mjs';
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const perp=p=>[-p[1],p[0]];
const dist=(a,b)=>Math.hypot(...sub(a,b));
const norm=s=>s.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const mean=ps=>ps.reduce(([x,y],[a,b])=>[x+a/ps.length,y+b/ps.length],[0,0]);
const shared=(a,b)=>a.some(r=>b.includes(r));

// A visual station never combines GTFS IDs or adds a transfer. Every mark
// retains the route and original platform, even if its name is drawn once.
export function stationInk(marks,plan,k,gap,individual=false){
  const byId=new Map(),labels=[],bars=[],pairs=[],taken=new Set(),platforms=new Map();
  const ground=n=>n.ground??n.pos;
  const lanes=m=>m.port?.arms??[];
  for(const m of marks){
    if(m.dim)continue;
    let list=byId.get(m.node.id);if(!list)byId.set(m.node.id,list=[]);list.push(m);
  }
  const rows=[...byId.values()].map(list=>{
    const n=list[0].node,p=mean(list.map(m=>m.p));
    return {n,list,p,ground:ground(n),axis:list.find(m=>m.arrow)?.axis??list[0].axis??[1,0]};
  });
  const rank=row=>Math.max(...row.list.map(m=>m.rank));
  const label=(rows,name)=>{
    const list=rows.flatMap(r=>r.list),ids=rows.map(r=>r.n.id),at=mean(list.map(m=>m.p));
    const pick=rows.reduce((a,b)=>rank(a)>=rank(b)?a:b);
    const item={name:displayStopName(name),ids,p:at,axis:pick.axis,rank:rank(pick),id:pick.n.id,bold:list.some(m=>m.selected||m.hub||m.terminal)};
    labels.push(item);return item;
  };
  const sameNames=new Map();
  for(const r of rows){
    const key=norm(r.n.name);let group=sameNames.get(key);if(!group)sameNames.set(key,group=[]);
    const peer=group.find(g=>g.every(s=>individual?r.n.parent&&s.n.parent===r.n.parent:dist(s.ground,r.ground)<=(r.n.parent&&s.n.parent===r.n.parent?2:1.15)));
    if(peer)peer.push(r);else group.push([r]);
  }
  const anchors=[];
  for(const groups of sameNames.values())for(const group of groups){
    const item=label(group,group[0].n.name);
    if(individual)continue;
    const marks=group.flatMap(r=>r.list),axis=item.axis,n=perp(axis);
    const sameAxis=marks.filter(m=>Math.abs(dot(m.axis||axis,axis))>.89);
    const ordered=sameAxis.slice().sort((a,b)=>dot(a.p,n)-dot(b.p,n));
    if(ordered.length<2||dot(sub(ordered.at(-1).p,ordered[0].p),n)<gap*.62)continue;
    const values=ordered.map(m=>dot(m.p,axis)).sort((a,b)=>a-b);
    const center=values[Math.floor(values.length*.5)];
    const commonParent=group.length>1&&group[0].n.parent&&group.every(r=>r.n.parent===group[0].n.parent);
    const limit=commonParent?Math.max(13,Math.min(51,k*.92)):Math.max(9,Math.min(21,k*.6));
    const points=[];
    for(const m of ordered){
      const delta=center-dot(m.p,axis);
      if(Math.abs(delta)>limit)continue;
      const p=[m.p[0]+axis[0]*delta,m.p[1]+axis[1]*delta];
      const twin=points.find(t=>dist(t.p,p)<1.55);
      platforms.set(m,{role:'bar',p,ids:item.ids,caption:item.name,duplicate:!!twin});
      if(!twin)points.push({p,m});
    }
    if(points.length<2){
      for(const m of ordered)platforms.delete(m);
      continue;
    }
    const ends=[points[0].p,points.at(-1).p];
    const bar={points:ends,ids:item.ids,id:item.id,caption:item.name,kind:'station'};
    bars.push(bar);
    item.p=mean(ends);anchors.push({item,ends,group,axis,ground:mean(group.map(r=>r.ground)),
      hub:group.some(r=>r.n.verified||r.list.some(m=>m.main))});
    if(group.length>1||group.some(r=>r.n.verified||r.list.some(m=>m.main)))for(const r of group)taken.add(r.n.id);
  }
  if(individual)return {labels,bars,platforms,pairs};
  const pairCandidates=[],blocks=new Map();
  const cell=1,block=(x,y)=>x+':'+y;
  for(const r of rows){
    const key=block(Math.floor(r.ground[0]/cell),Math.floor(r.ground[1]/cell));
    let list=blocks.get(key);if(!list)blocks.set(key,list=[]);list.push(r);
  }
  // Proximity alone does not identify opposite kerbs. Require the same
  // service, opposite measured directions and parallel in/out approaches.
  for(const a of rows){
    if(taken.has(a.n.id)||a.list.some(m=>m.main))continue;
    const x=Math.floor(a.ground[0]/cell),y=Math.floor(a.ground[1]/cell);
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(const b of blocks.get(block(x+dx,y+dy))||[]){
      if(a.n.id>=b.n.id||taken.has(b.n.id)||b.list.some(m=>m.main)||norm(a.n.name)===norm(b.n.name))continue;
      const d=dist(a.ground,b.ground),screen=dist(a.p,b.p);
      if(d<.045||d>.94||screen>Math.max(68,k*1.14,gap*17.4)||!shared(a.n.routes,b.n.routes))continue;
      const match=a.list.some(m=>m.arrow&&b.list.some(n=>n.route===m.route&&n.arrow&&dot(m.arrow,n.arrow)<-.7&&
        (lanes(m).some(p=>lanes(n).some(q=>p.i===q.i||
          (plan.rows[p.i].chain!=null&&plan.rows[p.i].chain===plan.rows[q.i].chain)))||
          (Math.abs(dot(m.axis,n.axis))>.9&&Math.abs(dot(sub(a.ground,b.ground),m.axis))<.53))));
      if(match)pairCandidates.push({a,b,d});
    }
  }
  pairCandidates.sort((a,b)=>a.d-b.d);
  for(const {a,b} of pairCandidates){
    if(taken.has(a.n.id)||taken.has(b.n.id))continue;
    taken.add(a.n.id);taken.add(b.n.id);
    const previous=labels.find(l=>l.ids.length===1&&l.id===a.n.id),other=labels.find(l=>l.ids.length===1&&l.id===b.n.id);
    if(!previous||!other)continue;
    previous.hidden=other.hidden=true;
    const sort=new Intl.Collator('id',{numeric:true});
    const names=[a.n.name,b.n.name].sort(sort.compare);
    const group=label([a,b],names.join(' / '));
    const axis=a.axis,normal=perp(axis),aim=dot(group.p,axis);
    const facing=Math.abs(dot(a.axis,b.axis))>.9&&Math.abs(dot(sub(a.p,b.p),normal))>3;
    for(const m of [...a.list,...b.list]){
      const delta=aim-dot(m.p,axis);
      const p=facing&&Math.abs(dot(m.axis,axis))>.9&&Math.abs(delta)<Math.min(32,k*.48)?
        [m.p[0]+axis[0]*delta,m.p[1]+axis[1]*delta]:m.p;
      platforms.set(m,{role:'opposite',p});
    }
    for(let i=bars.length-1;i>=0;i--)if(bars[i].ids.length===1&&[a.n.id,b.n.id].includes(bars[i].id))bars.splice(i,1);
    pairs.push(group);
  }
  // Nearby substantial platforms on different corridors can share an
  // elbow. Require two actual station bars, a short ground distance and a
  // different alignment; leave consecutive platforms on the same corridor alone.
  const close=[];
  for(const [i,a] of anchors.entries())if(a.hub)for(const b of anchors.slice(i+1)){
    if(!b.hub||norm(a.item.name)===norm(b.item.name))continue;
    const d=dist(a.ground,b.ground);if(d>2.14||d<.18)continue;
    if(Math.abs(dot(a.axis,b.axis))>.72&&Math.abs(dot(sub(a.ground,b.ground),perp(a.axis)))<.47)continue;
    const end=a.ends.flatMap(p=>b.ends.map(q=>({p,q,d:dist(p,q)}))).sort((p,q)=>p.d-q.d)[0];
    if(end.d<12||end.d>Math.min(168,Math.max(48,k*2.38)))continue;
    if(Math.min(Math.abs(end.p[0]-end.q[0]),Math.abs(end.p[1]-end.q[1]))<4)continue;
    close.push({a,b,end,d});
  }
  close.sort((a,b)=>a.d-b.d);
  const joined=new Set();
  for(const {a,b,end:{p,q}} of close){
    if(joined.has(a)||joined.has(b))continue;
    const options=[[p[0],q[1]],[q[0],p[1]]],va=perp(a.axis),vb=perp(b.axis),ids=[...a.item.ids,...b.item.ids];
    const score=z=>Math.abs(dot(sub(z,p),va))/dist(z,p)+Math.abs(dot(sub(z,q),vb))/dist(z,q);
    options.sort((x,y)=>score(y)-score(x));
    const elbow=options[0];
    if(rows.some(r=>!ids.includes(r.n.id)&&r.list.some(m=>m.main)&&
      Math.min(segmentDistance(r.p,p,elbow),segmentDistance(r.p,elbow,q))<8))continue;
    joined.add(a);joined.add(b);
    bars.push({points:[p,elbow,q],ids,id:a.item.id,caption:a.item.name+' / '+b.item.name,kind:'nearby'});
  }
  return {labels:labels.filter(l=>!l.hidden),bars,platforms,pairs};
}

export function segmentDistance(p,a,b){
  const v=sub(b,a),t=Math.min(1,Math.max(0,dot(sub(p,a),v)/(dot(v,v)||1)));
  return dist(p,[a[0]+v[0]*t,a[1]+v[1]*t]);
}

// Names get a set of candidate boxes, then slightly more room with a
// leader. Small stops compete for space instead of failing a fixed quota.
export function placeLocalNames(names,marks,bars,width,height,measure,occupied,blocked,overInk=()=>false,strict=false){
  const items=[];
  for(const {p:[x,y],radius:r,dim} of marks)if(!dim)occupied([x-r-1,y-r-1,x+r+1,y+r+1]);
  for(const bar of bars)for(let j=1;j<bar.points.length;j++){
    const a=bar.points[j-1],b=bar.points[j],d=dist(a,b),n=Math.ceil(d/10)||1;
    for(let i=0;i<=n;i++){
      const x=a[0]+(b[0]-a[0])*i/n,y=a[1]+(b[1]-a[1])*i/n;
      occupied([x-4,y-4,x+4,y+4]);
    }
  }
  const maxWidth=width<560?112:153;
  const nameData=names.map(item=>{
    const font=item.bold?13:12,rows=[];
    let line='';
    for(const word of item.name.split(/\s+/)){
      const next=line?line+' '+word:word;
      if(line&&measure(next,font,item.bold)>maxWidth){rows.push(line);line=word;}else line=next;
    }
    if(line)rows.push(line);
    return {...item,font,rows,w:Math.ceil(Math.max(1,...rows.map(s=>measure(s,font,item.bold)))),h:rows.length*(font+1)};
  }).sort((a,b)=>b.rank-a.rank||a.id-b.id);
  for(const l of nameData){
    const [x,y]=l.p,[dx,dy]=l.axis,side=perp([dx,dy]);
    const vectors=[side,side.map(x=>-x),[1,0],[-1,0],[0,-1],[0,1],[.7,-.7],[-.7,-.7],[.7,.7],[-.7,.7]];
    put:for(const avoidInk of strict?[true]:[true,false]) for(const r of avoidInk?[8,14,21,31,43,59,76,96,118]:[8,14,21,31,43,59,76]){
      for(const [a,b] of vectors){
        const left=x+a*r-l.w*(1-a)*.5,top=y+b*r-l.h*(1-b)*.5,box=[left-2,top-2,left+l.w+2,top+l.h+2];
        if(box[0]<7||box[1]<10||box[2]>width-7||box[3]>height-9||blocked(box)||avoidInk&&overInk(box))continue;
        const q=[Math.max(left,Math.min(left+l.w,x)),Math.max(top,Math.min(top+l.h,y))],length=dist(l.p,q);
        const leader=length>15?[[x+(q[0]-x)*5/length,y+(q[1]-y)*5/length],q]:null;
        const yy=top+(l.font+1)*.5;
        occupied(box);
        items.push({...l,x:left,y:yy,leader,box,text:l.name});
        break put;
      }
    }
  }
  return items;
}
