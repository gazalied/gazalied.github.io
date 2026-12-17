import {routeColor} from '../transit/feed.mjs';
import {movementStyle} from '../cartography/movement-layout.mjs';
import {displayStopName} from '../app/display-names.mjs';
import {connectedBoardingLanes} from '../cartography/boarding-composition.mjs';
import {occupiedInk} from '../cartography/junction-connectors.mjs';
import {designColor} from '../cartography/design-style.mjs';

const clampLabel=(v,a,b)=>Math.max(a,Math.min(v,b));
const cache=new WeakMap();
const cellSize=12;
const comparePaths=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
function indexPaths(input){
  const paths=input.slice().sort(comparePaths),cells=new Map();
  for(const path of paths)visit(path.box,key=>{
    if(!cells.has(key))cells.set(key,[]);
    cells.get(key).push(path);
  });
  return {paths,cells};
}
function visit([a,b,c,d],fn){
  for(let x=Math.floor(a/cellSize);x<=Math.floor(c/cellSize);x++)
    for(let y=Math.floor(b/cellSize);y<=Math.floor(d/cellSize);y++)fn(x+':'+y);
}
function nearby({paths,cells},ext){
  if((ext[2]-ext[0])*(ext[3]-ext[1])/cellSize**2>cells.size)return paths;
  const found=new Set();
  visit(ext,key=>{for(const p of cells.get(key)??[])found.add(p);});
  return [...found].sort(comparePaths);
}

export function movementView(layout,opt,w,h,cam,measure,T){
  const {hidden,focus,dark}=opt,scene=layout.movementScene;
  const {k,x,y,ratio=1}=cam;
  const design=opt.styleConfig??layout.styleConfig;
  const limits=design?.scale??{network:2.55,locality:6.4,details:22};
  const overview=ratio<limits.network&&!opt.all,district=!overview&&(ratio<limits.locality||k<limits.details)&&!opt.all;
  if(design)T={...T,paper:dark?design.background.night:design.background.color};
  const mode=opt.laneMode==='detailed'?'detailed':'compact';
  const aggregate=overview||district&&mode==='compact';
  let indexed=cache.get(layout);
  if(!indexed){
    indexed={lanes:indexPaths(scene.lanes),joins:indexPaths(scene.joins),overview:indexPaths(scene.overview),
      ordinals:new Map(Object.keys(layout.patternPaths).map((key,i)=>[key,i]))};
    cache.set(layout,indexed);
  }
  const sparse=design&&opt.routes.size-hidden.size===1;
  const stroke=Math.min(8.3,Math.max(layout.semanticLayout?4.6:sparse?1.75:.70,k*(design?.routes.width??movementStyle.stroke)));
  const separator=Math.min(1.6,k*(design?.routes.casing??movementStyle.casing));
  const position=([a,b])=>[x+a*k,y+b*k];
  const areaScale=layout.semanticLayout?Math.max(1,Math.min(5,6.1/(k*(design.routes.width+design.routes.gap)))):1;
  const bankScale=bank=>Math.max(1,Math.min(areaScale,12/Math.max(1,bank??1)));
  const expanded=(p,c,scale=areaScale)=>c?[c[0]+(p[0]-c[0])*scale,c[1]+(p[1]-c[1])*scale]:p;
  const margin=layout.semanticLayout?42:12;
  const ext=[(-margin-x)/k,(-margin-y)/k,(w+margin-x)/k,(h+margin-y)/k];
  const overlap=(a,b)=>a[0]<=b[2]&&a[1]<=b[3]&&a[2]>=b[0]&&a[3]>=b[1];
  const tint=id=>layout.semanticLayout&&scene.displayColors?.[id]&&!design?.routes.colors?.[id]&&!design?.routes.palette?.length?routeColor(scene.displayColors[id],dark):design?designColor(design,opt.routes.get(id),id,dark):routeColor(opt.routes.get(id)?.diagramColor,dark);
  const emphasis=new Set(opt.attention?.routes??(focus?[focus]:[]));
  const attention=Boolean(opt.attention||focus),shown=new Set(),brightStops=new Set(opt.attention?.stops??[]);
  function visiblePath(l,isJoin){
    if(hidden.has(l.route)||!overlap(l.box,ext))return [];
    const supported=isJoin?(!opt.activePattern||l.patterns.includes(indexed.ordinals.get(opt.activePattern))):
      (!opt.patternSegments||(l.sourceEdges??[l.segment]).some(i=>opt.patternSegments.has(i)));
    const selectedEdge=!opt.stopSegments||(l.sourceEdges??[l.segment]).some(i=>opt.stopSegments.get(i)?.has(l.route));
    const lit=emphasis.has(l.route)&&supported&&(isJoin||selectedEdge);
    if(aggregate&&!lit)return [];
    const mute=attention&&!lit,route=l.route,main=[0,1,2,12].includes(Number(opt.routes.get(route)?.type));
    shown.add(route);
    return [{...l,points:l.points.map((p,i)=>{const f=i/Math.max(1,l.points.length-1),scale=bankScale(l.bankStart)+(bankScale(l.bankEnd)-bankScale(l.bankStart))*f;return position(expanded(p,l.centerPoints?.[i],scale));}),routes:[route],color:mute?T.muted:tint(route),
      width:mute?Math.min(stroke,1.25):stroke,alpha:mute?.14:(design?.routes.opacity??1),
      top:lit?3:layout.semanticLayout?(l.level??0):isJoin&&design?.crossings.treatment==='junction-casing'?2:main?1:0,casing:!mute,bend:0}];
  }
  const grouped=aggregate?nearby(indexed.overview,ext).flatMap(l=>{
    if(!overlap(l.box,ext))return [];
    const routes=l.routes.filter(r=>!hidden.has(r));
    if(!routes.length)return [];
    routes.forEach(r=>shown.add(r));
    return [{...l,points:l.points.map(position),routes,route:routes.length===1?routes[0]:null,
      color:attention?T.muted:routes.length===1?tint(routes[0]):T.bundle,width:routes.length>2?2.8:1.9,
      alpha:attention?.24:.95,top:0,casing:false,bend:0}];
  }):[];
  const lines=[...grouped,...(!aggregate||attention?nearby(indexed.lanes,ext).flatMap(l=>visiblePath(l,false)):[])];
  const joins=!aggregate||attention?nearby(indexed.joins,ext).flatMap(l=>visiblePath(l,true)):[];

  const detailed=mode==='detailed'&&!overview&&!district;
  const occupied=design&&detailed?occupiedInk([...lines,...joins],separator,w,h):null;
  function coversInk(box){
    return occupied&&[...occupied(box)].some(item=>{
      if(!overlap(box,item.box))return false;
      let lo=0,hi=1;
      for(let axis=0;axis<2;axis++){
        const delta=item.b[axis]-item.a[axis],min=box[axis]-item.radius,max=box[axis+2]+item.radius;
        if(!delta){if(item.a[axis]<min||item.a[axis]>max)return false;continue;}
        const a=(min-item.a[axis])/delta,b=(max-item.a[axis])/delta;
        lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));
      }
      return lo<=hi;
    });
  }
  const sorted=layout.stops.flatMap(node=>{
    const selected=node.id===opt.stop,hub=node.verified||node.routes.length>=4||!!node.parent,terminal=node.terminal;
    if(!selected&&!overlap([node.pos[0],node.pos[1],node.pos[0],node.pos[1]],ext))return [];
    const dim=attention&&!brightStops.has(node.id)&&!selected;
    if(!selected&&(overview&&!node.verified&&!(terminal&&node.routes.length>4)||district&&!hub&&!terminal))return [];
    const rank=Number(selected)*10000+Number(!dim)*500+Number(hub)*80+Number(terminal)*30+node.routes.length;
    return [{node,selected,hub,terminal,dim,rank}];
  }).sort((a,b)=>b.rank-a.rank||a.node.id-b.node.id);
  const stops=[],texts=[],badges=[],bars=[],boxes=[],cells=new Set();
  for(const m of sorted){
    const {node,hub,selected,dim}=m;
    const valid=route=>!hidden.has(route)&&(!opt.serviceIndex||node.stopIds.some(id=>opt.serviceIndex.get(id)?.has(route)));
    const marks=node.stations?.flatMap(s=>s.marks??[]).filter(p=>valid(p.route))??[];
    if(!marks.length&&!selected)continue;
    const mid=marks[Math.floor(marks.length/2)];
    const p=position(expanded(mid?.pos??node.pos,mid?.center,bankScale(mid?.bank)));
    if(p[0]<-5||p[1]<-5||p[0]>w+5||p[1]>h+5)continue;
    const step=overview?26:district?13:8,key=Math.floor(p[0]/step)+':'+Math.floor(p[1]/step);
    if(cells.has(key)&&!selected)continue;
    cells.add(key);
    const radius=selected?5:design?design.stations.radius*(hub?1:.82):hub?3:2.2;
    const active=selected&&focus?marks.filter(m=>m.route===focus):marks;
    const visible=detailed&&active.length?active:[{pos:marks[Math.floor(marks.length/2)]?.pos??node.pos}];
    const drawn=new Set(),local=[];
    for(const {route,pos} of visible){
      const member=marks.find(m=>m.pos===pos);
      const point=position(expanded(pos,member?.center,bankScale(member?.bank))),key2=point.map(x=>Math.round(x*2)).join(':');
      if(drawn.has(key2))continue;
      drawn.add(key2);
      const style=design?.stations;
      const directions=style?.directional==='triangle'&&route&&detailed&&node.bearings?.find(b=>b[0]===route)?.[1];
      const arrow=directions?.length===1&&!hub?directions[0]:null;
      const mark={...m,p:point,radius,stroke:route?tint(route):T.outline,alpha:dim?.28:1,route,arrow,
        fill:style&&!dark?style.fill:undefined,outline:style?.outline};
      stops.push(mark);local.push(mark);
    }
    if(occupied&&!dim&&design.stations.shared==='connected-dots')
      bars.push(...connectedBoardingLanes(local,k*(design.routes.width+design.routes.gap)*areaScale,occupied));
    if(!opt.labels||dim||(!layout.semanticLayout&&!hub&&!selected&&!m.terminal&&stops.length>80))continue;
    const text=displayStopName(node.name),bold=hub||selected,font=design?design.labels.size-Number(!bold):bold?11:10;
    const width=measure(text,font,bold)+5;
    for(const [dx,dy] of [[8,-10],[8,11],[-width-8,-10],[-width-8,11],[-width/2,-13],[-width/2,15],
      [8,-21],[-width-8,21],[10,-30],[-width-10,30],[15,1],[-width-15,1], [22,-42],[-width-22,42],[35,-14],[-width-35,14],[35,30],[-width-35,-30],[60,0],[-width-60,0]]){
      const X=p[0]+dx,Y=p[1]+dy,box=[X-2,Y-7,X+width,Y+7];
      if(!selected&&(box[0]<4||box[1]<4||box[2]>w-4||box[3]>h-4||boxes.some(old=>overlap(old,box))||coversInk(box)))continue;
      boxes.push(box);texts.push({text,x:X,y:Y,font,bold,box,id:node.id,ids:[node.id],...(layout.semanticLayout&&Math.hypot(dx,dy)>25?{leader:[p,[clampLabel(p[0],X,X+width),Y]]}:null)});break;
    }
  }
  if(opt.labels&&!overview&&design?.labels.badges!==false){
    const tagged=new Set();
    if(layout.semanticLayout&&detailed){
      const banks=new Map();
      for(const line of lines)if(line.alpha>.8){if(!banks.has(line.segment))banks.set(line.segment,[]);banks.get(line.segment).push(line);}
      for(const bank of [...banks.values()].sort((a,b)=>b.length-a.length)){
        const fresh=bank.filter(l=>!tagged.has(l.route));
        if(fresh.length<2)continue;
        const mid=bank.map(l=>l.points[l.points.length>>1]),p=[0,1].map(k=>mid.reduce((s,q)=>s+q[k],0)/mid.length);
        const a=bank[0].points[0],b=bank[0].points.at(-1),len=Math.hypot(b[0]-a[0],b[1]-a[1]);
        if(len<12)continue;
        const n=[-(b[1]-a[1])/len,(b[0]-a[0])/len],half=Math.max(...mid.map(q=>Math.hypot(q[0]-p[0],q[1]-p[1])));
        const size=Math.max(11,design.labels.size),items=fresh.map(l=>{const text=opt.routes.get(l.route)?.code??l.route;return {text,color:l.color,id:l.route,width:measure(text,size,true)+8};});
        const rows=[];let row=[],width=0;
        for(const item of items){if(row.length&&width+item.width>152){rows.push(row);row=[];width=0;}row.push(item);width+=item.width;}if(row.length)rows.push(row);
        const maxWidth=Math.max(...rows.map(r=>r.reduce((n,a)=>n+a.width,0))),height=rows.length*(size+4);
        for(const sign of [-1,1]){
          const offset=half+Math.abs(n[0])*maxWidth/2+Math.abs(n[1])*height/2+13;
          const X=p[0]+n[0]*offset*sign,Y=p[1]+n[1]*offset*sign,box=[X-maxWidth/2,Y-height/2,X+maxWidth/2,Y+height/2];
          if(box[0]<5||box[1]<5||box[2]>w-5||box[3]>h-5||boxes.some(q=>overlap(q,box))||coversInk(box))continue;
          boxes.push(box);
          rows.forEach((r,i)=>{const ww=r.reduce((s,t)=>s+t.width,0),yy=Y-height/2+(i+.5)*(size+4);let x=-ww/2;
            const tags=r.map(t=>{tagged.add(t.id);const tag={...t,from:x};x+=t.width;return tag;});
            badges.push({x:X,y:yy,r:0,dx:1,dy:0,size,box:[X-ww/2,yy-7,X+ww/2,yy+7],tags,...(i===0?{leader:[[p[0]+n[0]*half*sign,p[1]+n[1]*half*sign],[X-n[0]*maxWidth/2*sign,Y-n[1]*height/2*sign]]}:null)});
          });
          break;
        }
      }
    }
    for(const l of (layout.semanticLayout?lines.slice().sort((a,b)=>Math.hypot(b.points.at(-1)[0]-b.points[0][0],b.points.at(-1)[1]-b.points[0][1])-Math.hypot(a.points.at(-1)[0]-a.points[0][0],a.points.at(-1)[1]-a.points[0][1])):lines)){
      if(l.alpha<.8||tagged.has(l.route))continue;
      const candidates=layout.semanticLayout?[ [l.points[0],l.points.at(-1)],...l.points.slice(1).map((p,i)=>[l.points[i],p])]:l.points.slice(1).map((p,i)=>[l.points[i],p]);
      for(const [a,b] of candidates){
        const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
        const text=opt.routes.get(l.route)?.code??l.route,size=design?Math.max(layout.semanticLayout?12:9,design.labels.size-1):10,width=measure(text,size,true)+5;
        if(length<(layout.semanticLayout?9:width+12))continue;
        const x=(a[0]+b[0])/2,y=(a[1]+b[1])/2,offset=design?l.width/2+9:7;
        const normal=[-(b[1]-a[1])/length,(b[0]-a[0])/length];
        const positions=design?[[x+normal[0]*(offset+width/2),y+normal[1]*offset],
          [x-normal[0]*(offset+width/2),y-normal[1]*offset]]:[[x,y-offset]];
        for(const [px,py] of positions){
          const box=[px-width/2,py-7,px+width/2,py+7];
          if(box[0]<6||box[1]<6||box[2]>w-6||box[3]>h-6||boxes.some(old=>overlap(old,box))||coversInk(box))continue;
          boxes.push(box);tagged.add(l.route);
          badges.push({x:px,y:py,r:0,dx:1,dy:0,size,box,tags:[{text,color:l.color,id:l.route,from:-width/2,width}]});
          break;
        }
        if(tagged.has(l.route))break;
      }
    }
  }
  return {T,design,separator,lines,joins,stops,texts,badges,bars,stations:[],arrows:[],grid:null,mode,
    level:overview?'Network':district?'Area':'Local',locality:!overview&&!district,overview,district,displayed:shown.size};
}
