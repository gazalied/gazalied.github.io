import {defaultDesign,designColor} from '../cartography/design-style.mjs';
import {servicesAtStops,stationServices} from '../transit/station-services.mjs';
import {drawStationSymbol,stationSymbol,stationSymbolHit} from '../cartography/station-symbols.mjs';
import {metersPerPixel,mercatorCamera,onScreen} from './viewport.mjs';
import {contextInk,contextOpacity} from './diagram.mjs';
import {resolveStations} from '../transit/station-geometry.mjs';
import {displayStopName} from '../app/display-names.mjs';
const STYLES=['https://tiles.openfreemap.org/styles/positron','https://tiles.openfreemap.org/styles/dark'];
const fc=features=>({type:'FeatureCollection',features});
const f=(type,coordinates,properties)=>({type:'Feature',geometry:{type,coordinates},properties});
const background=(dark,style)=>({version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':dark?(style?.background.night??'#171d28'):(style?.background.color??'#edf1f7')}}]});
const inList=(key,ids)=>['in',['get',key],['literal',ids]];
const and=(a,b)=>a&&b?['all',a,b]:a??b;
const patternFilter=o=>o?.stopScope?['any',inList('key',o.stopScope.shapeKeys),inList('pattern',o.stopScope.patternKeys)]:
  o?.shapeKeys?.length?inList('key',o.shapeKeys):
  o?.pattern?['any',['==',['get','pattern'],o.pattern],['==',['get','pattern'],'']]:null;
export function servesScope(feature,scope){
  return scope.shapeKeys.includes(feature.key)||scope.patternKeys.includes(feature.pattern);
}
const routeWidth=['interpolate',['linear'],['zoom'],8,2,14,4.5,18,6.5];
export class GeographicView {
  constructor(el,events){Object.assign(this,{el,events,map:null,opening:null,dark:false,needsFit:true,feed:null,revision:0});}
  async open(){
    if(this.opening)return this.opening;
    this.opening=(async()=>{
      const ml=await import('../vendor/maplibre-gl.mjs');
      ml.setWorkerUrl(new URL('../vendor/maplibre-gl-worker.mjs',import.meta.url).href);
      try{
        this.map=new ml.Map({container:this.el,style:background(this.dark),center:[106.82,-6.2],zoom:10,maxZoom:20,renderWorldCopies:false,attributionControl:false,dragRotate:true,pitchWithRotate:false,touchPitch:false,maxPitch:0});
      }catch(err){this.el.querySelectorAll('.maplibregl-canvas-container,.maplibregl-control-container').forEach(e=>e.remove());throw err;}
      this.labels=document.createElement('canvas');this.labels.className='geo-labels';this.labels.setAttribute('aria-hidden','true');
      this.map.getCanvasContainer().append(this.labels);
      this.map.on('render',()=>this.drawLabels());
      this.map.addControl(new ml.AttributionControl({compact:false}),'bottom-right');
      this.map.on('style.load',()=>{this.layers();if(this.needsFit)this.fit();});
      this.map.on('click',e=>{if(!this.events.tap?.([e.lngLat.wrap().lng,e.lngLat.lat]))this.pick(e.point,e.originalEvent?.pointerType==='mouse'||e.originalEvent?.sourceCapabilities?.firesTouchEvents===false);});
      this.map.on('mousemove',e=>{
        if(!this.map.getLayer('arteri-stops'))return;
        const station=this.stationHit(e.point,true);
        const h=station||this.map.queryRenderedFeatures(e.point,{layers:['arteri-stops','arteri-routes']})[0];
        this.map.getCanvas().style.cursor=h?'pointer':'grab';
        this.map.getCanvas().title=station?.title??'';
      });
      this.map.on('move',()=>this.events.move?.(this.map.getBearing()));
      this.map.on('zoom',()=>this.events.zoom?.(this.map.getZoom()));
      this.useBasemap();
      return this;
    })();
    return this.opening;
  }
  async useBasemap(){
    const id=++this.revision,dark=this.dark;
    try{
      if(this.opt?.styleConfig?.background.context===false){
        this.map.setStyle(background(dark,this.opt.styleConfig),{diff:false});this.events.basemap?.(null);return;
      }
      const response=await fetch(STYLES[Number(dark)],{signal:AbortSignal.timeout(6500)});
      if(!response.ok)throw Error('Basemap unavailable');
      const style=await response.json();
      if(this.revision!==id)return;
      this.map.setStyle(style,{diff:false});
      this.events.basemap?.(true);
    }catch(_){
      if(this.revision!==id)return;
      this.map.setStyle(background(dark,this.opt?.styleConfig),{diff:false});this.events.basemap?.(false);
    }
  }
  setFeed(feed,opt,fit=true){
    if(feed!==this.feed){this.feed=feed;this.needsFit=true;this.features(opt.styleConfig);}
    this.options(opt);
    if(fit&&this.needsFit)this.fit();
  }
  geographicPaths(design){
    const feed=this.feed,limit=design?.geographic.displacement??0;
    const previous=this.geographicJob;
    if(previous?.feed===feed&&previous.limit===limit)return previous.shapes;
    previous?.worker?.terminate();
    const job=this.geographicJob={feed,limit,shapes:feed.geometry};
    if(!limit)return job.shapes;
    try{
      const worker=job.worker=new Worker(new URL('../workers/geographic-worker.mjs',import.meta.url),{type:'module'});
      const finish=()=>{worker.terminate();job.worker=null;};
      worker.onmessage=({data})=>{
        finish();
        if(this.geographicJob!==job)return;
        const offsets=new Map(data);
        job.shapes=feed.geometry.map((shape,index)=>offsets.has(index)?
          {...shape,coords:offsets.get(index),displaced:true}:shape);
        this.features(this.opt?.styleConfig??design);
      };
      worker.onerror=finish;
      worker.postMessage({feed:{geometry:feed.geometry,routes:feed.routes.map(({id,type})=>({id,type}))},limit});
    }catch(_){job.worker?.terminate();job.worker=null;}
    return job.shapes;
  }
  features(design=this.opt?.styleConfig){
    if(!this.feed)return;
    this.style=design??defaultDesign;
    const routes=new Map(this.feed.routes.map(r=>[r.id,r]));
    const shapes=this.geographicPaths(design);
    this.shapes=fc(shapes.map(g=>f('LineString',g.coords,{rid:g.route,key:g.key||'',pattern:g.pattern||'',source:g.source,
      displaced:!!g.displaced,color:designColor(this.style,routes.get(g.route),g.route,false),night:designColor(this.style,routes.get(g.route),g.route,true)})));
    const {stations,byStop}=resolveStations(this.feed);
    this.points=fc(this.feed.stops.map(s=>f('Point',s.xy,{sid:s.id,name:displayStopName(s.name),station:byStop.get(s.id)?.id??''})));
    const index=this.access=servicesAtStops(this.feed),stops=new Map(this.feed.stops.map(s=>[s.id,s]));
    this.routes=routes;
    this.patternByKey=new Map(this.feed.patterns.map(p=>[p.key,p]));
    this.stations=new Map([...stations.values()].filter(station=>station.stopIds.length>1).map(station=>{
      const extent=station.groupExtent??station.extents[0],positions=station.stopIds.map(id=>stops.get(id).xy);
      return [station.id,{...station,extent,positions,services:stationServices(index,station.stopIds)}];
    }));
    let a=Infinity,b=Infinity,c=-Infinity,d=-Infinity;
    const add=([x,y])=>{a=Math.min(x,a);b=Math.min(y,b);c=Math.max(x,c);d=Math.max(y,d);};
    for(const p of this.feed.stops)add(p.xy);
    if(!Number.isFinite(a))for(const s of this.feed.geometry)for(const p of s.coords)add(p);
    this.bounds=[a,b,c,d];this.layers();
  }
  layers(){
    const m=this.map;if(!m||!this.shapes||!m.getStyle())return;
    try{
      const source=(id,data,maxzoom)=>{
        const current=m.getSource(id);
        if(current)current.setData(data);else m.addSource(id,{type:'geojson',data,maxzoom});
      };
      source('arteri-shapes',this.shapes,18);source('arteri-points',this.points,18);
      const line=(id,paint)=>{if(!m.getLayer(id))m.addLayer({id,type:'line',source:'arteri-shapes',layout:{'line-cap':'round','line-join':'round'},paint});};
      line('arteri-casing',{'line-color':'#f9faff','line-width':['interpolate',['linear'],['zoom'],8,3,14,6.5,18,8.5]});
      line('arteri-routes',{'line-color':['get','color'],'line-width':routeWidth});
      line('arteri-focus',{'line-color':['get','color'],'line-width':['interpolate',['linear'],['zoom'],8,4,14,6,18,8]});
      if(!m.getLayer('arteri-stops'))m.addLayer({id:'arteri-stops',type:'circle',source:'arteri-points',minzoom:9,paint:{'circle-color':'#fbfdff','circle-radius':['interpolate',['linear'],['zoom'],9,1.5,13,3.1,17,5],'circle-stroke-color':'#26344a','circle-stroke-width':1.1}});
      if(!m.getLayer('arteri-selected'))m.addLayer({id:'arteri-selected',type:'circle',source:'arteri-points',paint:{'circle-color':'#fbfdff','circle-radius':6,'circle-stroke-color':'#d74632','circle-stroke-width':2}});
      this.apply();
    }catch(_){/* A pending style.load will apply the sources. */}
  }
  options(opt){
    const previous=this.opt?.styleConfig;
    const change=this.dark!==opt.dark||previous?.background.context!==opt.styleConfig?.background.context||
      previous?.background.color!==opt.styleConfig?.background.color||previous?.background.night!==opt.styleConfig?.background.night;
    this.opt=opt;this.dark=opt.dark;
    if(this.feed&&this.style!==(opt.styleConfig??defaultDesign))this.features(opt.styleConfig);
    if(this.map&&change)this.useBasemap();
    this.apply();
  }
  apply(){
    const m=this.map,o=this.opt;if(!m?.getLayer('arteri-routes')||!o)return;
    const filter=o.hidden.size?['!',inList('rid',[...o.hidden])]:null;
    const {attention}=o,color=['get',o.dark?'night':'color'],gray=contextInk(o.dark);
    const emphasis=attention?and(inList('rid',attention.routes),patternFilter(o)):null;
    m.setFilter('arteri-casing',and(filter,emphasis));
    m.setFilter('arteri-routes',and(filter,emphasis?['!',emphasis]:null));
    m.setFilter('arteri-focus',emphasis?and(filter,emphasis):inList('rid',[]));
    m.setPaintProperty('arteri-routes','line-color',attention?gray:color);
    m.setPaintProperty('arteri-focus','line-color',color);
    m.setPaintProperty('arteri-casing','line-color',o.dark?'#16202d':'#f9faff');
    m.setPaintProperty('arteri-routes','line-opacity',attention?contextOpacity.line:.88);
    const style=o.styleConfig;
    m.setPaintProperty('arteri-routes','line-width',attention?2:style?routeWidth.map((v,i)=>[4,6,8].includes(i)?v*style.routes.width/.114:v):routeWidth);
    for(const id of ['arteri-routes','arteri-focus','arteri-casing'])if(style){
      m.setLayoutProperty(id,'line-cap',style.routes.cap);
      m.setLayoutProperty(id,'line-join',style.routes.join);
    }
    m.setPaintProperty('arteri-casing','line-opacity',.86);
    const visibleStops=o.hidden.size?this.feed.stops.filter(s=>s.routes.some(r=>!o.hidden.has(r))).map(s=>s.id):null;
    m.setFilter('arteri-stops',visibleStops?inList('sid',visibleStops):null);
    const activeStops=attention?inList('sid',attention.stops):null;
    const withContext=(bright,dim)=>activeStops?['case',activeStops,bright,dim]:bright;
    m.setPaintProperty('arteri-stops','circle-color',withContext('#fbfdff',gray));
    m.setPaintProperty('arteri-stops','circle-stroke-color',withContext('#26344a',gray));
    m.setPaintProperty('arteri-stops','circle-opacity',withContext(1,contextOpacity.stop));
    m.setPaintProperty('arteri-stops','circle-stroke-opacity',withContext(1,contextOpacity.stop));
    m.setLayoutProperty('arteri-stops','circle-sort-key',withContext(1,0));
    m.setFilter('arteri-selected',['==',['get','sid'],o.station?'':o.geoStop||'']);
    m.triggerRepaint();
  }
  drawLabels(){
    const m=this.map,canvas=this.labels;if(!canvas)return;
    const zoom=m.getZoom(),ready=this.opt&&m.getLayer('arteri-stops');
    const show=ready&&this.opt.labels&&zoom>=14,symbols=ready&&zoom>=15.5;
    this.symbols=[];
    canvas.hidden=!show&&!symbols;if(canvas.hidden)return;
    const w=this.el.clientWidth,h=this.el.clientHeight,k=Math.min(2,devicePixelRatio||1);
    if(!w||!h)return;
    if(canvas.width!==Math.round(w*k)||canvas.height!==Math.round(h*k)){
      canvas.width=Math.round(w*k);canvas.height=Math.round(h*k);
    }
    const ctx=canvas.getContext('2d');if(!ctx)return;
    const design=this.opt.styleConfig;
    ctx.setTransform(k,0,0,k,0,0);ctx.clearRect(0,0,w,h);
    ctx.font=design?'600 '+design.labels.size+'px "'+design.labels.font+'", sans-serif':'600 12px "PT Sans", sans-serif';
    ctx.textBaseline='middle';ctx.lineWidth=3;ctx.lineJoin='round';
    ctx.strokeStyle=this.dark?'#171d28':'#fff';ctx.fillStyle=this.dark?'#f5f8ff':'#162237';
    const scoped=this.opt.attention?new Set(this.opt.attention.stops):null;
    const features=m.queryRenderedFeatures({layers:['arteri-stops']}),seen=new Set(),boxes=[];
    const selected=this.opt.geoStop;
    const symbolLabels=[];
    if(symbols){
      const ids=new Set(features.map(p=>p.properties.station).filter(Boolean));
      if(this.opt.station)ids.add(this.opt.station);
      const list=[...ids].map(id=>this.stations.get(id)).filter(Boolean).sort((a,b)=>
        Number(b.id===this.opt.station)-Number(a.id===this.opt.station)||b.services.length-a.services.length||a.id.localeCompare(b.id));
      const intersects=([a,b,c,d])=>boxes.some(r=>a<r[2]&&r[0]<c&&b<r[3]&&r[1]<d);
      for(const station of list){
        const isSelected=station.id===this.opt.station;
        if(!isSelected&&selected&&station.stopIds.includes(selected))continue;
        if(scoped&&!isSelected&&!station.stopIds.some(id=>scoped.has(id)))continue;
        const axis=station.extent?.axis.map(xy=>this.toScreen(xy));
        const points=station.positions.map(xy=>this.toScreen(xy));
        const center=axis?axis[0].map((v,i)=>(v+axis[1][i])/2):[0,1].map(i=>points.reduce((total,p)=>total+p[i],0)/points.length);
        const spread=2*Math.max(...points.map(p=>Math.hypot(p[0]-center[0],p[1]-center[1])));
        if(!isSelected&&(spread>64||!axis&&spread>33||zoom<16.3&&station.services.length<2))continue;
        const symbol=stationSymbol(station,station.services,this.routes,{at:center,axis,
          minWidth:axis?Math.min(86,Math.hypot(axis[0][0]-axis[1][0],axis[0][1]-axis[1][1])+5):0,
          maxDots:w<600?5:7,design,hidden:this.opt.hidden,dark:this.dark,selected:isSelected,focus:this.opt.focus,pattern:this.opt.pattern});
        if(!symbol||!onScreen(center,w,h)||intersects(symbol.box))continue;
        this.symbols.push(symbol);boxes.push(symbol.box);seen.add(station.id);
        symbolLabels.push({name:symbol.name,x:center[0],y:symbol.box[1]-8,center:true});
      }
      for(const symbol of this.symbols)drawStationSymbol(ctx,symbol);
    }
    if(design&&symbols){
      const linked=new Set();
      for(const feature of features){
        const id=feature.properties.sid;
        if(linked.has(id)||linked.size>=24||scoped&&!scoped.has(id))continue;
        linked.add(id);this.drawBoardingAssociation(ctx,feature);
      }
    }
    if(!show)return;
    const putLabel=({name,x,y,center=false})=>{
      const width=Math.min(185,ctx.measureText(name).width);
      const left=center?x-width/2:x+8+width<=w-5?x+8:x-width-8;
      const box=[left-3,y-7,left+width+3,y+7];
      if(left<5||left+width>w-5||y<12||y>h-12||boxes.some(b=>box[0]<b[2]&&box[2]>b[0]&&box[1]<b[3]&&box[3]>b[1]))return;
      boxes.push(box);ctx.strokeText(name,left,y,185);ctx.fillText(name,left,y,185);
    };
    for(const label of symbolLabels)putLabel(label);
    if(selected)features.sort((a,b)=>Number(b.properties.sid===selected)-Number(a.properties.sid===selected));
    for(const p of features){
      const {sid,name,station}=p.properties,key=station||sid;
      if(!name||seen.has(key)||scoped&&!scoped.has(sid))continue;
      seen.add(key);
      const {x,y}=m.project(p.geometry.coordinates);
      putLabel({name,x,y});
      if(boxes.length>=100)break;
    }
  }
  drawBoardingAssociation(ctx,feature){
    const map=this.map,id=feature.properties.sid,served=this.access.get(id);
    if(!served?.size)return;
    const {x,y}=map.project(feature.geometry.coordinates);
    const matches=map.queryRenderedFeatures([[x-26,y-26],[x+26,y+26]],{layers:['arteri-routes','arteri-focus']});
    let near=null,best=26;
    for(const match of matches){
      const {rid,key,pattern}=match.properties;
      if(!served.get(rid)?.calls.some(call=>{
        const p=this.patternByKey.get(call.pattern);
        return p?.key===pattern||p?.shapeKeys?.includes(key);
      }))continue;
      const lines=match.geometry.type==='LineString'?[match.geometry.coordinates]:match.geometry.coordinates;
      for(const line of lines){
        let a=null;
        for(const xy of line){
          const b=map.project(xy);
          if(a){
            const dx=b.x-a.x,dy=b.y-a.y;
            const t=Math.max(0,Math.min(1,((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy||1)));
            const q=[a.x+t*dx,a.y+t*dy],d=Math.hypot(q[0]-x,q[1]-y);
            if(d<best){best=d;near=q;}
          }
          a=b;
        }
      }
    }
    if(!near||best<6)return;
    // A short leader identifies the serving ink and leaves the actual GTFS
    // boarding point anchored to its supplied geographic coordinate.
    ctx.save();ctx.strokeStyle=this.dark?'#c7d1e1':'#45576d';ctx.lineWidth=1;ctx.setLineDash([2,2]);
    ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(...near);ctx.stroke();ctx.restore();
  }
  stationHit(point,fine){
    for(const symbol of this.symbols??[]){
      const hit=stationSymbolHit(symbol,point.x,point.y,fine);
      if(hit)return hit;
    }
    return null;
  }
  pick(point,fine=false){
    const m=this.map;if(!m?.getLayer('arteri-stops'))return;
    const box=[[point.x-6,point.y-6],[point.x+6,point.y+6]];
    const body=this.stationHit(point,false),symbol=body&&this.symbols.find(s=>s.id===body.id);
    const marks=m.queryRenderedFeatures(point,{layers:['arteri-selected','arteri-stops']});
    const actual=marks.find(mark=>!symbol?.stopIds.includes(mark.properties.sid));
    if(actual){this.events.pick?.({type:'geoStop',id:actual.properties.sid});return;}
    if(body){this.events.pick?.(fine?this.stationHit(point,true):body);return;}
    const nearby=m.queryRenderedFeatures(box,{layers:['arteri-selected','arteri-stops']})[0]?.properties.sid;
    if(nearby){this.events.pick?.({type:'geoStop',id:nearby});return;}
    const fs=m.queryRenderedFeatures(box,{layers:['arteri-focus','arteri-routes']});
    const ids=[...new Set(fs.map(x=>x.properties.rid))];
    this.events.pick?.(ids.length?{type:'bundle',ids,road:true}:null);
  }
  resize(fit=true){this.map?.resize();if(fit&&this.needsFit)this.fit();}
  toScreen(xy){
    if(!this.map||!xy)return null;
    const {x,y}=this.map.project(xy);return [x,y];
  }
  getView(mark){
    if(!this.map||!this.el.clientWidth)return null;
    const {lng,lat}=this.map.getCenter(),zoom=this.map.getZoom();
    const at=mark&&onScreen(this.toScreen(mark.xy),this.el.clientWidth,this.el.clientHeight);
    return {center:[lng,lat],metersPerPixel:metersPerPixel(lat,zoom),stop:at?mark.id:null};
  }
  setView(view){
    if(!this.map||!view)return false;
    this.needsFit=false;
    this.map.jumpTo(mercatorCamera(view));
    this.events.zoom?.(this.map.getZoom());
    return true;
  }
  fit(){
    const m=this.map;if(!m||!this.bounds?.every(Number.isFinite)||!this.el.clientWidth)return;
    const [a,b,c,d]=this.bounds;
    m.fitBounds([[a,b],[c,d]],{duration:0,padding:this.el.clientWidth<500?32:70,maxZoom:17});
    this.needsFit=false;this.events.zoom?.(m.getZoom());
  }
  fitRoute(id){
    this.fitMatches(p=>p.rid===id&&(this.opt?.shapeKeys?.length?this.opt.shapeKeys.includes(p.key):!this.opt?.pattern||!p.pattern||p.pattern===this.opt.pattern));
  }
  fitServingRoutes(){
    const {hidden,attention,stopScope}=this.opt;
    if(!attention||!stopScope)return;
    const routes=new Set(attention.routes);
    this.fitMatches(p=>!hidden.has(p.rid)&&routes.has(p.rid)&&servesScope(p,stopScope));
  }
  fitMatches(match){
    if(!this.map||!this.shapes||!this.el.clientWidth)return;
    let a=Infinity,b=Infinity,c=-Infinity,d=-Infinity;
    for(const f of this.shapes.features)if(match(f.properties))for(const [x,y] of f.geometry.coordinates){
      a=Math.min(a,x);b=Math.min(b,y);c=Math.max(c,x);d=Math.max(d,y);
    }
    if(![a,b,c,d].every(Number.isFinite))return;
    const side=this.el.clientWidth>930?Math.min(370,this.el.clientWidth*.34):0;
    this.map.fitBounds([[a,b],[c,d]],{duration:200,padding:{left:52,right:52+side,top:52,bottom:52},maxZoom:17});
  }
  zoom(delta){if(this.map)this.map.easeTo({zoom:this.map.getZoom()+delta,duration:140});}
  goStop(xy,minZoom=15.25){this.map?.easeTo({center:xy,zoom:Math.max(this.map.getZoom(),minZoom),duration:250});}
}
