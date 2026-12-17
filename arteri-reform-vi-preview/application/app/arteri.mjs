import {defaultDesign,designs,designKey,normalizeDesign} from '../cartography/design-style.mjs';
import {accessLabel,passengerAccess,servicesAtStops,stationServices} from '../transit/station-services.mjs';
import {resolveStations} from '../transit/station-geometry.mjs';
import {displayStopName} from './display-names.mjs';
import {fieldTools} from '../fieldwork/field.mjs';
import {combineNetworks} from '../transit/layers.mjs';
import {restoreLocal,saveLocal} from '../storage/storage.mjs';
import {ENGINE,MAX_ZIP,routeColor} from '../transit/feed.mjs';
import {diagramPoint,geographicPoint,metersPerPixel,onScreen,validReference} from '../maps/viewport.mjs';
import {DiagramView} from '../maps/diagram.mjs';
import {GeographicView} from '../maps/geographic.mjs';
import {patternSegments,stopService,stopServiceSegments} from '../transit/pattern-paths.mjs';
import {nearbyStopIndex} from '../transit/nearby.mjs';

const $=id=>document.getElementById(id), number=n=>Number(n).toLocaleString('en-GB');
const duration=ms=>ms<1000?Math.round(ms)+' ms':(ms/1000).toFixed(1)+' s';
const fmt='arteri-map', LEGACY=['arteri-0.1.0','arteri-0.0.2','arteri-0.0.3','arteri-0.0.4','arteri-0.0.5','arteri-0.0.6','arteri-0.0.7','arteri-0.0.8','arteri-0.0.9','arteri-0.0.10','arteri-0.0.11','arteri-0.0.12','arteri-0.0.13','arteri-0.0.14'], SVG='http://www.w3.org/2000/svg';
const state={id:0,busy:false,list:'routes',mode:'diagram',laneMode:'detailed',grid:false,labels:true,hidden:new Set(),routes:new Map(),stops:new Map(),patterns:new Map(),nodeForStop:new Map(),focus:null,selection:null,layout:null,full:null,feed:null,basemap:null,fallback:false,styleConfig:defaultDesign};
function node(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;}
function icon(id){const s=document.createElementNS(SVG,'svg'),u=document.createElementNS(SVG,'use');u.setAttribute('href','#i-'+id);s.setAttribute('aria-hidden','true');s.append(u);return s;}
function button(text,fn,cls='text-btn'){const b=node('button',cls,text);b.type='button';b.onclick=fn;return b;}
let remembered;try{
  remembered=localStorage.getItem('arteri-theme');
  const saved=localStorage.getItem('arteri-lanes');
  if(saved==='compact'||saved==='detailed')state.laneMode=saved;
  state.grid=localStorage.getItem('arteri-grid')==='on';
}catch(_){}
state.dark=remembered?remembered==='dark':matchMedia('(prefers-color-scheme: dark)').matches;
const diagram=new DiagramView($('schematic'),{pick,zoom:k=>{if(state.mode==='diagram')scale(k);},detail:d=>{state.sceneDetail=d;if(state.mode==='diagram')updateBadge();}});
const drawFallback=new DiagramView($('fallbackCanvas'),{pick:h=>pick(h?.type==='stop'?{type:'geoStop',id:drawFallback.layout?.stops[h.id]?.stopIds[0]}:h),zoom:k=>{if(state.mode==='geo'&&state.fallback)scale(k);}});
let field=null,geo=null,worker=null,viewRequest=0,viewTransfer=null,flashTimer;
const colors=(id)=>routeColor(state.routes.get(id)?.diagramColor,state.dark);
function mapFocus(){
  const stops=state.geoStop?(state.selection?.group??[state.geoStop]):null;
  if(state.focus)return {routes:[state.focus],stops:stops??state.routePattern?.stops??[]};
  if(!stops)return null;
  const routes=[...new Set(stops.flatMap(id=>state.stops.get(id)?.routes??[]))];
  return {...stopService(routes.flatMap(id=>state.patterns.get(id)||[]),stops),stops};
}
function diagramOptions(useFallback=false){
  const index=useFallback?state.fallbackIndex:state.nodeForStop,focus=mapFocus();
  const key=state.routePattern?.key;
  const compiled=state.layout?.styleConfig;
  const styleConfig=useFallback?null:compiled&&designKey(compiled)!==designKey(state.styleConfig)?compiled:state.styleConfig;
  return {routes:state.routes,hidden:state.hidden,focus:state.focus,styleConfig,
    pattern:useFallback?null:state.routePattern?.stops.map(id=>state.nodeForStop.get(id)).filter(id=>id!=null),
    patternSegments:useFallback?null:patternSegments(state.layout?.patternPaths?.[key]),
    journeys:useFallback?null:(focus?.patterns??(key?[state.routePattern]:[])).map(p=>
      ({route:p.route,key:p.key,arcs:state.layout?.patternPaths?.[p.key]})),
    stopSegments:!useFallback&&focus?.patterns?stopServiceSegments(state.layout,focus.patterns):null,
    stopShapes:useFallback&&focus?.patterns?new Set(focus.shapeKeys):null,
    stopPatterns:useFallback&&focus?.patterns?new Set(focus.patternKeys):null,
    shapes:useFallback?state.routePattern?.shapeKeys:null, fallbackPattern:useFallback?key:null,
    attention:focus&&{routes:focus.routes,stops:focus.stops.map(id=>index?.get(id)).filter(id=>id!=null)},
    stationModel:state.stationModel,serviceIndex:state.serviceIndex,station:state.selection?.station,
    sourceStop:state.selection?.station?null:state.geoStop,activePattern:key,
    stop:index?.get(state.geoStop)??null,labels:state.labels,dark:state.dark,all:useFallback,laneMode:state.laneMode,grid:state.grid};
}
function geoOptions(){
  const selection=mapFocus();
  return {hidden:state.hidden,styleConfig:state.styleConfig,attention:selection&&{routes:selection.routes,stops:selection.stops},
    shapeKeys:state.routePattern?.shapeKeys,pattern:state.routePattern?.key,
    focus:state.focus,station:state.selection?.station??null,stopScope:selection?.patterns?{shapeKeys:selection.shapeKeys,patternKeys:selection.patternKeys}:null,
    geoStop:state.geoStop,dark:state.dark,labels:state.labels};
}
function updateBadge(){
  const d=state.sceneDetail,b=$('viewBadge'),geo=state.mode==='geo';
  $('diagramTools').hidden=geo; b.hidden=geo; $('northUp').hidden=!geo||state.fallback;
  const tag=geo?'Geographic · GTFS coordinates':state.preview&&!state.layout?'Schematic · Building corridors':
    state.layout?state.hidden.size?number(state.routes.size-state.hidden.size)+' routes shown':
    d?.overview?number(state.layout.stats.routes)+' routes':d?.district?'Area map':'Local map':'Not to scale';
  if(b.textContent!==tag)b.textContent=tag;
  $('oneWayKey').hidden=geo||state.laneMode!=='detailed'||!d?.locality;
  $('diagramKey').hidden=geo;
}
function diagramControls(){
  for(const b of document.querySelectorAll('[data-lanes]'))b.setAttribute('aria-pressed',String(state.laneMode===b.dataset.lanes));
  $('gridToggle').setAttribute('aria-pressed',String(state.grid));
}
function scale(k){$('scale').textContent=!Number.isFinite(k)?'—':Math.round(k*100)+'%';}
function mapOptions(){diagram.setOptions(diagramOptions());if(state.fallback)drawFallback.setOptions(diagramOptions(true));geo?.options(geoOptions());}
function theme(dark){
  state.dark=dark;document.documentElement.dataset.theme=dark?'dark':'light';
  $('themeIcon').setAttribute('href',dark?'#i-sun':'#i-moon');
  const desc=dark?'Light mode':'Dark mode';$('themeToggle').setAttribute('aria-label',desc);$('themeToggle').title=desc;
  $('themeToggle').setAttribute('aria-pressed',String(dark));
  try{localStorage.setItem('arteri-theme',dark?'dark':'light');}catch(_){}
  mapOptions();renderList();renderInspector();
}
function phase(text,kind='',percent=null){
  $('phaseText').textContent=text;$('runStatus').dataset.state=kind;
  $('activity').hidden=percent===null;
  if(percent!==null)$('progress').value=percent;
}
function resultState(){
  $('saveSvg').disabled=!state.layout||state.layout.corridors.length===0;
  $('saveMap').disabled=!state.layout||!state.feed;
  $('buildShown').hidden=!state.hidden.size||state.hidden.size>=state.routes.size;
  $('buildShown').disabled=state.busy;
  $('emptyMap').hidden=!!(state.mode==='geo'?state.feed:state.layout||state.preview);
  updateBadge();
  if(!$('emptyMap').hidden){$('emptyMap').querySelector('h2').textContent=state.busy?'Building your map':'Open a network';$('emptyMap').querySelector('p').textContent=state.busy?(state.feed?'Geographic view is available while the schematic builds.':'Reading stops and routes on your device.'):'Choose a GTFS ZIP to start.';}
  $('diagramKey').hidden=state.mode!=='diagram'||!state.layout;
  $('labelsToggle').hidden=false;
  notice();
}
function notice(){
  const f=state.feed,text=[];
  if(f&&state.mode==='geo'){
    if(state.fallback)text.push('MapLibre needs WebGL2. Showing the feed on a blank map.');
    else if(state.basemap===false)text.push('Street tiles unavailable. The transit feed is still shown.');
    if(f.hasFallback)text.push('Routes without shapes are drawn between stops.');
  }else if(f){
    if(f.hasFallback||state.layout?.stats.estimatedLinks)text.push(state.layout?.style==='stops'?'No route shapes · Diagram estimated from stop order':'Dashed lines · Estimated from stop order');
    text.push(...f.warnings.filter(t=>!t.includes('without shapes')));
  }
  $('notice').hidden=!text.length;$('notice').textContent=text.join(' ');
}
function buildFallback(){
  if(!state.feed)return;
  const feed=state.feed, origin=feed.stops[0]?.xy||feed.geometry[0].coords[0];
  const reference={origin,offset:[0,0],unit:400};
  const xy=p=>diagramPoint(p,reference);
  let a=Infinity,b=Infinity,c=-Infinity,d=-Infinity;
  const place=p=>{const r=xy(p);a=Math.min(a,r[0]);b=Math.min(b,r[1]);c=Math.max(c,r[0]);d=Math.max(d,r[1]);return r;};
  const stops=feed.stops.map((s,id)=>({id,name:s.name,pos:place(s.xy),stopIds:[s.id],routes:s.routes,degree:s.routes.length}));
  const corridors=feed.geometry.map(g=>({points:g.coords.map(place),routes:[g.route],shapeKey:g.key,pattern:g.pattern}));
  state.fallbackIndex=new Map(feed.stops.map((s,i)=>[s.id,i]));
  drawFallback.setLayout({stops,corridors,reference,stats:{corridors:corridors.length},bounds:[a,b,c,d]},diagramOptions(true));
}
function selectAnchor(id,view){
  const xy=state.stops.get(id)?.xy;
  if(!xy)return null;
  const index=view===diagram?state.nodeForStop.get(id):view===drawFallback?state.fallbackIndex?.get(id):null;
  return {id,xy,index};
}
function readView(mode){
  const view=mode==='diagram'?diagram:state.fallback?drawFallback:geo;
  if(!view||view===geo&&geo.feed!==state.feed||!state.feed)return null;
  const snapshot=view.getView(selectAnchor(state.geoStop,view));
  if(!snapshot||snapshot.stop||snapshot.metersPerPixel>21||!state.routePattern)return snapshot;
  // If a route is open, keep a nearby call as a landmark when switching.
  // A large schematic displacement (e.g. at a toll exit) should not make
  // the route disappear from a close zoom just because no stop was clicked.
  const el=view.el||view.canvas,w=el.clientWidth,h=el.clientHeight;
  let best=null,distance=Math.min(w,h)*.45;
  for(const id of state.routePattern.stops){
    const anchor=selectAnchor(id,view);if(!anchor)continue;
    const p=view===geo?view.toScreen(anchor.xy):view.toScreen(view.stopPosition(anchor.index));
    if(!onScreen(p,w,h))continue;
    const d=Math.hypot(p[0]-w/2,p[1]-h/2);
    if(d<distance){distance=d;best=anchor;}
  }
  return best?view.getView(best):snapshot;
}
function clearFlash(){
  clearTimeout(flashTimer);$('cameraMatch').hidden=true;
}
function revealMatch(point,stop){
  const glow=$('cameraMatch'),stage=glow.parentElement,w=stage.clientWidth,h=stage.clientHeight;
  const p=onScreen(point,w,h)?point:[w/2,h/2];
  glow.dataset.target=stop&&p===point?'stop':'center';
  glow.style.left=p[0]+'px';glow.style.top=p[1]+'px';
  glow.hidden=false;
  const ring=glow.firstElementChild;
  for(const anim of ring.getAnimations?.()||[])anim.cancel();
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)ring.animate?.([
    {transform:'scale(.6)',opacity:1},{transform:'scale(1.35)',opacity:.9,offset:.36},{transform:'scale(1.95)',opacity:0}
  ],{duration:1050,easing:'ease-out'});
  clearTimeout(flashTimer);flashTimer=setTimeout(clearFlash,1050);
}
function acceptView(view,transfer){
  if(!transfer||transfer.feed!==state.feed||!view)return false;
  const anchor=selectAnchor(transfer.stop,view);
  if(!view.setView(transfer,anchor))return false;
  if(viewTransfer===transfer)viewTransfer=null;
  const when=selectAnchor(transfer.stop||state.geoStop,view);
  const point=view===geo?view.toScreen(when?.xy):view.toScreen(view.stopPosition(when?.index));
  revealMatch(point,Boolean(when));
  return true;
}
async function showMode(mode){
  if(mode===state.mode&&(mode==='diagram'||state.fallback||geo?.map))return;
  const from=state.mode,previous=viewTransfer?.feed===state.feed?viewTransfer:null;
  const snapshot=previous||readView(from);
  const transfer=snapshot?previous||{...snapshot,feed:state.feed}:null;
  const request=++viewRequest;
  viewTransfer=transfer;clearFlash();
  state.mode=mode;$('geoTab').setAttribute('aria-pressed',String(mode==='geo'));$('diagramTab').setAttribute('aria-pressed',String(mode==='diagram'));
  $('schematicLayer').hidden=mode!=='diagram';$('geographic').hidden=mode!=='geo'||state.fallback;
  $('mapFallback').hidden=mode!=='geo'||!state.fallback;
  for(const button of $('inspector').querySelectorAll('[data-route-view]'))button.setAttribute('aria-pressed',String(button.dataset.routeView===mode));
  resultState();
  if(mode==='diagram'){
    diagram.resize();acceptView(diagram,transfer);diagram.draw();
    scale(diagram.cam&&diagram.base?diagram.cam.k/diagram.base.k:NaN);return;
  }
  $('scale').textContent='—';
  if(state.fallback){
    drawFallback.resize();acceptView(drawFallback,transfer);drawFallback.draw();return;
  }
  if(!geo)geo=new GeographicView($('geographic'),{pick,tap:xy=>field?.tap(xy),move:bearing=>{field?.overlay();$('northUp').style.setProperty('--bearing',(-bearing)+'deg');},zoom:k=>{if(state.mode==='geo')$('scale').textContent='Zoom '+k.toFixed(1);},basemap:ok=>{state.basemap=ok;notice();}});
  const map=geo;
  try{
    map.options(geoOptions());await map.open();
    if(request!==viewRequest)return;
    const switching=transfer?.feed===state.feed;
    if(state.feed)map.setFeed(state.feed,geoOptions(),!switching);
    map.resize(!switching);
    acceptView(map,transfer);
  }catch(error){
    if(request!==viewRequest)return;
    console.warn('Arteri geographic map:',error);
    state.fallback=true;geo=null;$('geographic').hidden=true;$('mapFallback').hidden=false;
    buildFallback();acceptView(drawFallback,transfer);resultState();
  }
}
function workerForJob(){
  if(worker)return worker;
  const url=new URL('../workers/compile-worker.mjs',import.meta.url);
  worker=new Worker(url,{type:'module'});
  worker.onmessage=({data})=>{
    if(state.id!==data.id)return;
    if(data.type==='progress'){
      const {name,percent,done,total}=data.stage;
      phase(name+(total?' · '+number(done)+' / '+number(total):'') ,'busy',percent);
    }
    if(data.type==='preview'&&!state.layout){
      diagram.setLayout(data.layout,diagramOptions(),state.preview===true);state.preview=true;resultState();
    }
    if(data.type==='feed'){
      loadFeed(data.feed,state.pending.demo);state.workerHasFeed=true;state.parseMs=data.ms;
    }
    if(data.type==='layout'){
      const imported=state.pending.kind==='import';
      state.busy=false;setLayout(data.layout,state.pending.selected??null);field?.updateSettings();
      phase('Map ready'+' · '+number(data.layout.stats.routes)+' routes · '+(imported?'GTFS '+duration(state.parseMs)+' · ':'')+'layout '+duration(data.ms),'ready');resultState();
    }
    if(data.type==='error')failed(data.message);
  };
  worker.onerror=()=>{worker?.terminate();worker=null;state.workerHasFeed=false;failed('The layout worker could not start. Reload the page and try again.');};
  worker.onmessageerror=()=>{worker?.terminate();worker=null;state.workerHasFeed=false;failed('There was not enough memory to open this network.');};
  return worker;
}
function clearPreview(){if(!state.preview)return;state.preview=false;if(!state.layout)diagram.setLayout(null,diagramOptions());}
function failed(message){state.busy=false;clearPreview();phase(message,'error');resultState();}
function start(kind,demo=false,selected=null){
  if(state.busy)worker?.postMessage({type:'cancel'});
  const id=++state.id;clearPreview();state.busy=true;state.pending={kind,demo,selected};
  phase(kind==='import'?'Opening GTFS…':kind==='restore'?'Opening compiled map…':'Building schematic…','busy',2);resultState();return id;
}
let layers=[],reading=false,layerWrites=Promise.resolve();
async function persistLayers(){
  const copy=layers;
  const save=layerWrites.catch(()=>{}).then(()=>saveLocal('layers',{version:1,layers:copy}));
  layerWrites=save;
  try{await save;}catch{phase('Layers opened for this session. Device storage is unavailable.','error');}
}
function applyLayers(){
  const feed=combineNetworks(layers);
  if(!feed)throw Error('Keep at least one layer enabled.');
  const id=start('relayout');
  loadFeed(feed,layers.length===1&&layers[0].demo);
  workerForJob().postMessage({type:'model',id,model:state.feed,design:state.styleConfig});
  state.workerHasFeed=true;
}
async function updateLayers(next,persist=true){
  if(!next.some(l=>l.enabled!==false&&l.feed))throw Error('Keep at least one layer enabled.');
  layers=next;applyLayers();
  if(persist)await persistLayers();
}
async function parseLayer(file){
  if(file.size>MAX_ZIP)throw Error('Choose a GTFS ZIP under 32 MiB.');
  const buffer=await file.arrayBuffer();
  const reader=new Worker(new URL('../workers/compile-worker.mjs',import.meta.url),{type:'module'});
  try{return await new Promise((resolve,reject)=>{
    reader.onmessage=({data})=>{
      if(data.type==='feed')resolve(data.feed);
      if(data.type==='error')reject(Error(data.message));
    };
    reader.onerror=()=>reject(Error('Could not read the GTFS ZIP.'));
    reader.onmessageerror=()=>reject(Error('Feed is too large to open.'));
    reader.postMessage({type:'read',file:file.name,buffer},[buffer]);
  });}finally{reader.terminate();}
}
async function loadFile(file,base=false,isDemo=false){
  if(!file||reading)return;
  reading=true;field?.refresh();phase('Reading '+file.name+'…','busy',4);
  try{
    if(file.name.toLowerCase().endsWith('.json')){
      if(!base)throw Error('Choose a GTFS ZIP to add a layer.');
      if(file.size>96*1024*1024)throw Error('Choose an Arteri map under 96 MiB.');
      const saved=JSON.parse(await file.text());
      if(!validSave(saved))throw Error('Choose a compiled map saved by Arteri.');
      const other=layers.filter(l=>l.id!=='base');
      const layer={id:'base',label:saved.feed.name,feed:saved.feed,enabled:true};
      if(other.length){await updateLayers([layer,...other]);return;}
      const recompile=LEGACY.includes(saved.engine)||saved.layout.engine!=='movement-layout'||!saved.layout.styleConfig||!saved.layout.semanticLayout;
      if(saved.layout.styleConfig)selectDesign(normalizeDesign(saved.layout.styleConfig),false);
      layers=[layer];start('restore');loadFeed(saved.feed,false);state.workerHasFeed=false;state.hidden=new Set(saved.hidden||[]);
      if(['compact','detailed'].includes(saved.display?.mode))state.laneMode=saved.display.mode;
      if(typeof saved.display?.grid==='boolean')state.grid=saved.display.grid;
      diagramControls();
      if(recompile)buildSchematic('relayout',saved.layoutRoutes??null);
      else{
        setLayout(saved.layout,saved.layoutRoutes??null);state.busy=false;
        phase('Compiled map opened · '+number(saved.layout.stats.routes)+' routes','ready');
      }
      void showMode('diagram');renderList();resultState();
      await persistLayers();return;
    }
    const feed=await parseLayer(file);
    const replace=base||!layers.length||layers.length===1&&layers[0].demo;
    const layer={id:replace?'base':crypto.randomUUID(),enabled:true,label:feed.name,feed,demo:isDemo};
    await updateLayers(replace?[layer,...layers.filter(l=>l.id!=='base')]:[...layers,layer],!isDemo||layers.some(l=>!l.demo));
  }catch(e){if(state.busy)phase(e.message,'error');else failed(e.message);throw e;}
  finally{reading=false;field?.refresh();resultState();}
}
async function demo(){
  if(reading)return;
  const res=await fetch(new URL('../assets/demo.zip',import.meta.url));if(!res.ok)throw Error('The demo ZIP could not be loaded.');
  return loadFile(new File([await res.blob()],'river-city-demo.zip'),true,true);
}
function validSave(project){
  const f=project?.feed,l=project?.layout;
  const pt=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite);
  const idx=n=>Number.isSafeInteger(n)&&n>=0;
  return project?.format===fmt&&project.version===1&&[ENGINE,...LEGACY].includes(project.engine)&&f&&l&&typeof f.name==='string'&&typeof f.file==='string'&&f.counts&&
    Array.isArray(f.routes)&&f.routes.every(r=>typeof r?.id==='string'&&typeof r.name==='string'&&typeof r.code==='string')&&
    Array.isArray(f.stops)&&f.stops.every(s=>typeof s?.id==='string'&&typeof s.name==='string'&&pt(s.xy)&&Array.isArray(s.routes)&&Array.isArray(s.transfers))&&
    Array.isArray(f.geometry)&&f.geometry.length>0&&f.geometry.every(g=>Array.isArray(g?.coords)&&g.coords.length>=2&&g.coords.every(pt))&&
    Array.isArray(f.groups)&&Array.isArray(f.warnings)&&Array.isArray(f.patterns)&&f.patterns.every(p=>Array.isArray(p?.stops))&&
    (project.engine!==ENGINE||['arteri-default','movement-layout'].includes(l.engine)&&validReference(l.reference))&&l.stats&&Array.isArray(l.bounds)&&l.bounds.length===4&&l.bounds.every(Number.isFinite)&&
    Array.isArray(l.stops)&&l.stops.every((s,i)=>s?.id===i&&pt(s.pos)&&typeof s.name==='string'&&Array.isArray(s.stopIds)&&Array.isArray(s.routes)&&(s.stations==null||Array.isArray(s.stations)&&s.stations.every(a=>pt(a?.pos)&&Array.isArray(a.routes)&&(a.node==null||idx(a.node))))&&
      (s.bearings==null||Array.isArray(s.bearings)&&s.bearings.every(k=>Array.isArray(k)&&typeof k[0]==='string'&&Array.isArray(k[1])&&k[1].every(pt))))&&
    Array.isArray(l.corridors)&&l.corridors.every(c=>Array.isArray(c?.routes)&&Array.isArray(c.points)&&c.points.length>=2&&c.points.every(pt)&&
      (c.lanes==null||['compact','detailed'].every(mode=>Array.isArray(c.lanes[mode])&&c.lanes[mode].every(g=>Array.isArray(g)&&g.length&&g.every(id=>c.routes.includes(id))))&&
        (c.lanes.side==null||['main','forward','reverse'].every(side=>Array.isArray(c.lanes.side[side])&&c.lanes.side[side].every(id=>c.routes.includes(id))))))&&
    (l.patternPaths==null||typeof l.patternPaths==='object'&&!Array.isArray(l.patternPaths)&&Object.values(l.patternPaths).every(
      walk=>Array.isArray(walk)&&walk.every(k=>Number.isSafeInteger(k)&&k!==0&&Math.abs(k)<=l.corridors.length)))&&
    (project.engine!==ENGINE||l.engine==='movement-layout'&&validMovementSave(l,pt)||['compact','detailed'].every(mode=>Array.isArray(l.laneSlots?.[mode])&&
      l.laneSlots[mode].length===l.corridors.length&&l.laneSlots[mode].every((slots,i)=>
        Array.isArray(slots)&&slots.length===l.corridors[i].routes.length&&slots.every(Number.isFinite))))&&
    (l.stationGroups==null||Array.isArray(l.stationGroups)&&l.stationGroups.every(g=>typeof g?.name==='string'&&
      Array.isArray(g.members)&&g.members.length>1&&g.members.every(id=>idx(id)&&id<l.stops.length)))&&
    (l.grid==null||Number.isFinite(l.grid.step)&&l.grid.step>0)&&
    (l.overview==null||(l.stable===true&&Array.isArray(l.overview.routes)&&l.overview.routes.every(r=>typeof r==='string'))||Array.isArray(l.overview.bounds)&&l.overview.bounds.length===4&&l.overview.bounds.every(Number.isFinite)&&Array.isArray(l.overview.routes)&&Array.isArray(l.overview.corridors)&&l.overview.corridors.every(c=>Array.isArray(c?.routes)&&Array.isArray(c.points)&&c.points.length>=2&&c.points.every(pt))&&Array.isArray(l.overview.stops)&&l.overview.stops.every(n=>Number.isInteger(n?.id)&&l.stops[n.id]&&pt(n.pos)&&Array.isArray(n.routes)&&Array.isArray(n.stopIds)&&typeof n.name==='string'))&&
    (project.hidden==null||Array.isArray(project.hidden))&&(project.layoutRoutes==null||Array.isArray(project.layoutRoutes));
}
function validMovementSave(layout,point){
  const scene=layout.movementScene;
  const path=l=>Array.isArray(l?.box)&&l.box.length===4&&l.box.every(Number.isFinite)&&
    Array.isArray(l.points)&&l.points.length>=2&&l.points.every(point);
  return scene?.version===1&&Array.isArray(scene.lanes)&&scene.lanes.every(l=>path(l)&&typeof l.route==='string'&&
    Array.isArray(l.sourceEdges)&&l.sourceEdges.every(i=>Number.isSafeInteger(i)&&i>=0&&i<layout.corridors.length))&&
    Array.isArray(scene.joins)&&scene.joins.every(l=>path(l)&&typeof l.route==='string'&&
      Array.isArray(l.patterns)&&l.patterns.every(Number.isSafeInteger))&&
    Array.isArray(scene.overview)&&scene.overview.every(l=>path(l)&&Array.isArray(l.routes))&&
    layout.stops.every(s=>s.stations.every(a=>Array.isArray(a.marks)&&a.marks.every(m=>typeof m.route==='string'&&point(m.pos))));
}
function loadFeed(feed,example){
  if(feed.routes.some(r=>r.sourceColor&&r.diagramColor!==r.sourceColor))feed={...feed,routes:feed.routes.map(r=>({...r,diagramColor:r.sourceColor||r.diagramColor||r.color}))};
  viewTransfer=null;clearFlash();
  state.feed=feed;state.layout=null;state.preview=false;state.full=null;state.sceneDetail=null;state.layoutRoutes=null;state.nodeForStop.clear();state.hidden=new Set();
  state.routes=new Map(feed.routes.map(r=>[r.id,r]));state.stops=new Map(feed.stops.map(s=>[s.id,s]));state.patterns=new Map();
  state.nearby=nearbyStopIndex(feed.stops);
  for(const p of feed.patterns){if(!state.patterns.has(p.route))state.patterns.set(p.route,[]);state.patterns.get(p.route).push(p);}
  state.stationModel=resolveStations(feed);
  state.serviceIndex=servicesAtStops(feed);
  state.stationRoutes=new Map([...state.stationModel.stations].map(([id,station])=>[id,station.routes]));
  state.sortedStops=[...feed.stops].sort((a,b)=>b.routes.length-a.routes.length||a.name.localeCompare(b.name,'id'));
  state.focus=null;state.routePattern=null;state.geoStop=null;state.selection=null;$('search').value='';
  $('networkTitle').textContent=feed.name;
  $('sourceCounts').textContent=number(feed.counts.routes)+' routes · '+number(feed.counts.stops)+' served stops';
  $('sourceFile').textContent=example?'Fictional demo network':feed.file;
  diagram.setLayout(null,diagramOptions());if(state.fallback)buildFallback();if(geo?.map)geo.setFeed(feed,geoOptions());
  renderList();renderInspector();resultState();field?.refresh();
}
function setLayout(layout,selection){
  state.layout=layout;state.layoutRoutes=selection;if(!selection)state.full=layout;
  state.nodeForStop=new Map(layout.stops.flatMap(s=>s.stopIds.map(id=>[id,s.id])));
  diagram.setLayout(layout,diagramOptions(),state.preview===true);state.preview=false;
  if(state.mode==='diagram'&&viewTransfer)acceptView(diagram,viewTransfer);
}
function recompileVisible(all=false){
  const routes=state.feed?.routes.filter(r=>all||!state.hidden.has(r.id)).map(r=>r.id)||[];
  if(!routes.length)return;
  buildSchematic('relayout',all?null:routes);
}
function buildSchematic(kind,routes){
  if(!state.feed)return;
  const id=start(kind,false,routes);
  workerForJob().postMessage({type:state.workerHasFeed?'compile':'model',id,
    model:state.workerHasFeed?undefined:state.feed,routes,design:state.styleConfig});
  state.workerHasFeed=true;
}
function restoreIfSubset(){if(state.layoutRoutes&&state.full)setLayout(state.full,null);}
function handleVisibility(){
  restoreIfSubset();if(state.layoutRoutes&&!state.full){
    const compiled=new Set(state.layoutRoutes);
    if(state.feed.routes.some(r=>!state.hidden.has(r.id)&&!compiled.has(r.id)))recompileVisible(true);
  }
  if(state.focus&&state.hidden.has(state.focus)){state.focus=null;state.selection=null;state.routePattern=null;state.geoStop=null;}
  mapOptions();renderList();renderInspector();resultState();
}
function matchingRoutes(){const q=$('search').value.trim().toLowerCase();return (state.feed?.routes??[]).filter(r=>!q||(r.code+' '+r.name+' '+r.id+' '+(r.short||'')).toLowerCase().includes(q));}
function renderList(){
  const box=$('entries');if(!state.feed){box.replaceChildren();return;}
  const previous=box.scrollTop, query=$('search').value.trim().toLowerCase(), fragment=document.createDocumentFragment();
  $('filterBar').hidden=!(state.list==='routes'&&(query||state.hidden.size));$('filterMatches').hidden=!query;
  if(state.list==='routes'){
    const matches=matchingRoutes();$('exploreCount').textContent=number(state.routes.size-state.hidden.size)+(state.hidden.size?' enabled':' loaded');
    for(const r of matches){
      const row=node('div','route-row');row.dataset.focused=String(state.focus===r.id);row.dataset.hidden=String(state.hidden.has(r.id));
      const target=button('',()=>pick({type:'route',id:r.id},true),'route-main');
      const pill=node('span','route-code',r.code);pill.style.setProperty('--route',colors(r.id));
      const name=node('span','route-desc',r.name);target.append(pill,name);target.title=r.name;
      const visibility=button('',()=>{if(!state.hidden.delete(r.id))state.hidden.add(r.id);handleVisibility();},'icon-btn route-eye');
      const shown=!state.hidden.has(r.id);visibility.append(icon(shown?'eye':'hide'));visibility.classList.toggle('muted',!shown);
      visibility.setAttribute('aria-label',(shown?'Hide ':'Show ')+r.code);visibility.title=(shown?'Hide ':'Show ')+r.code;
      row.append(target,visibility);fragment.append(row);
    }
  }else{
    const matching=item=>!query||(item.name+' '+displayStopName(item.name)+' '+item.id).toLowerCase().includes(query);
    const stops=state.sortedStops.filter(matching);
    const stations=query?[...state.stationModel.stations.values()].filter(s=>s.stopIds.length>1&&matching(s)):[];
    $('exploreCount').textContent=number(stops.length)+' stops';
    for(const station of stations){
      const row=button('',()=>pick({type:'station',id:station.id},true),'stop-row');
      row.append(icon('pin'),node('span','entry-title',displayStopName(station.name)),node('small','','Station'));
      fragment.append(row);
    }
    for(const s of stops.slice(0,120)){
      const row=button('',()=>pick({type:'geoStop',id:s.id},true),'stop-row'+(state.geoStop===s.id?' is-selected':''));
      row.append(icon('pin'),node('span','entry-title',displayStopName(s.name)),node('small','',s.routes.length===1?'1 route':s.routes.length+' routes'));fragment.append(row);
    }
    if(stops.length>120)fragment.append(node('p','list-note','Showing 120 stops. Search to find the rest.'));
  }
  if(!fragment.childNodes.length)fragment.append(node('p','list-note',state.list==='routes'?'No matching routes.':'No matching stops.'));
  box.replaceChildren(fragment);box.scrollTop=previous;
}
function togglePanel(open){$('networkPanel').classList.toggle('open',open);$('panelToggle').setAttribute('aria-expanded',String(open));$('panelToggle').setAttribute('aria-label',open?'Hide network controls':'Show network controls');}
function selectStopOnMap(id){
  const d=state.nodeForStop.get(id),s=state.stops.get(id);
  if(d!=null&&state.mode==='diagram')diagram.goStop(d);
  if(state.mode==='geo'&&s){
    if(state.fallback){
      const view=drawFallback.getView();
      drawFallback.setView({center:s.xy,metersPerPixel:Math.min(view?.metersPerPixel??Infinity,metersPerPixel(s.xy[1],15.25))});
    }else{
      const station=state.selection?.station&&state.stationModel.stations.get(state.selection.station);
      geo?.goStop(station?.xy??s.xy,station&&(station.extents.length||station.groupExtent)?17.5:15.25);
    }
  }
}
function pick(h,center=false){
  if(h?.type==='station'){
    const station=state.stationModel?.stations.get(h.id);if(!station)return;
    const id=station.stopIds.find(id=>state.stops.get(id)?.routes.some(r=>!state.hidden.has(r)))??station.stopIds[0];
    h={type:'geoStop',id,station:station.id,group:station.stopIds,title:station.name};
  }
  if(h?.type==='stop'){
    const entry=state.layout?.stops[h.id];if(!entry)return;
    const group=[...new Set([...(h.group||[]).flatMap(i=>state.layout.stops[i]?.stopIds||[]),...entry.stopIds])];
    h={type:'geoStop',id:entry.stopIds[0],group,title:h.title||(group.length>1?'Boarding points':entry.name),nearby:h.nearby};
  }
  if(h?.type==='route'&&!state.routes.has(h.id))return;
  if(h?.type==='geoStop'&&!state.stops.has(h.id))return;
  state.selection=h;state.geoStop=h?.type==='geoStop'?h.id:null;
  state.focus=h?.type==='route'?h.id:null;
  if(state.routePattern?.route!==state.focus)state.routePattern=state.focus?defaultPattern(state.patterns.get(state.focus)):null;
  if(state.focus&&state.hidden.has(state.focus)){state.hidden.delete(state.focus);handleVisibility();}
  if(center&&state.geoStop)selectStopOnMap(state.geoStop);
  if(h){togglePanel(false);field?.close();}
  mapOptions();renderList();renderInspector();
}
function defaultPattern(patterns=[]){
  const score=p=>{
    const a=state.stops.get(p.stops[0])?.xy,b=state.stops.get(p.stops.at(-1))?.xy;
    if(!a||!b)return 0;
    const dx=((a[0]-b[0]+540)%360-180)*Math.cos((a[1]+b[1])*Math.PI/360),dy=a[1]-b[1];
    return Math.hypot(dx,dy)*(1+.13*Math.log1p(p.trips||0));
  };
  return patterns.reduce((best,p)=>!best||score(p)>score(best)?p:best,null);
}
function chip(id){const r=state.routes.get(id);if(!r)return node('span');
  const b=button(r.code,()=>pick({type:'route',id}),'route-chip');b.title=r.name;b.style.setProperty('--route',colors(id));return b;
}
function renderInspector(){
  const el=$('inspector'),s=state.selection,route=s?.type==='route';
  const scroll=route&&el.dataset.route===s.id?el.querySelector('.sequence')?.scrollTop??0:0;
  el.hidden=!s;el.classList.toggle('route-inspect',route);
  if(!s){delete el.dataset.route;el.replaceChildren();return;}
  el.dataset.route=route?s.id:'';
  const head=node('div','inspect-top'),names=node('div','inspect-names'),close=button('',()=>pick(null),'icon-btn close-inspect');
  close.append(icon('close'));close.setAttribute('aria-label','Close selection');head.append(names,close);
  const body=node('div','inspect-body');el.replaceChildren(head,body);
  const title=(type,text)=>names.append(node('div','kicker',type),node('h2','',text));
  if(s.type==='route'){
    renderRouteDetail(s.id,el,names,body,scroll);
  }else if(s.type==='geoStop'){
    const place=state.stops.get(s.id),group=s.group||[s.id];
    const station=state.stationModel.byStop.get(place.id),name=s.title||place.name;
    title(s.station?'Station':s.nearby?'Nearby boarding points':group.length>1?'Grouped stops':'Stop',displayStopName(name));
    if(displayStopName(name)!==name)body.append(node('p','','Source name · '+name));
    const services=stationServices(state.serviceIndex,group).sort((a,b)=>state.routes.get(a.id)?.rank-state.routes.get(b.id)?.rank);
    const routes=services.map(s=>s.id);
    const chips=node('div','chips');
    for(const service of services){
      const tag=chip(service.id),access=accessLabel(service);
      if(access){const code=state.routes.get(service.id)?.code??service.id;tag.title=code+' · '+access;tag.setAttribute('aria-label',tag.title);}
      chips.append(tag);
    }
    body.append(chips);
    const restrictions=services.flatMap(service=>{const label=accessLabel(service);return label?[state.routes.get(service.id)?.code+' · '+label]:[];});
    if(restrictions.length)body.append(node('p','',restrictions.join(' / ')));
    const actions=node('div','stop-actions');
    actions.append(button('Zoom to this area',()=>selectStopOnMap(s.id),'btn area-link'));
    if(routes.some(r=>!state.hidden.has(r)))actions.append(button('Fit serving routes',()=>{
      if(state.mode==='diagram')diagram.fitServingRoutes();
      else if(state.fallback)drawFallback.fitServingRoutes();
      else geo?.fitServingRoutes();
    },'btn area-link'));
    if(station&&!s.station&&station.stopIds.length>1)
      actions.append(button('Station details',()=>pick({type:'station',id:station.id}),'btn area-link'));
    body.append(actions);
    if(s.station&&(station.extents.length||station.groupExtent))
      body.append(node('p','','Station position and orientation use the spread of mapped boarding points. The rounded symbol shows its services.'));
    if(!s.station&&place.platform)body.append(node('p','','Platform '+place.platform));
    if(place.desc)body.append(node('p','',place.desc));
    if(group.length===1){
      const details=node('div','boarding-list');
      const list=routes.map(r=>{
        const heads=new Set(),patterns=state.patterns.get(r)||[];
        for(const p of patterns)for(let i=0;i<p.stops.length;i++){
          if(p.stops[i]!==place.id||i===p.stops.length-1||!passengerAccess(p.access?.[i]).pickup)continue;
          // Loop headsigns can name both ends. Use the next served stop
          // when neither the feed nor a distinct terminus gives a direction.
          const next=state.stops.get(p.stops[i+1])?.name;
          const end=p.stops[0]!==p.stops.at(-1)&&state.stops.get(p.stops.at(-1))?.name;
          const head=end&&(p.head||end)||next;
          if(head)heads.add(displayStopName(head));
        }
        return {r,heads:[...heads]};
      }).filter(x=>x.heads.length);
      if(list.length){
        details.append(node('div','inspect-subhead','Boarding directions'));
        for(const {r,heads} of list){
          const row=node('div','boarding-row');
          row.append(chip(r),node('span','',heads.join(' / ')));details.append(row);
        }
        body.append(details);
      }
    }
    if(group.length>1){const list=node('div','detail-list');list.append(node('div','inspect-subhead','Stops in this group'));
      for(const id of group){
        const s=state.stops.get(id);
        const code=s.platform?' · '+s.platform:group.some(k=>k!==id&&state.stops.get(k)?.name===s.name)?
          ' · '+s.routes.map(r=>state.routes.get(r)?.code).filter(Boolean).slice(0,4).join(', '):'';
        list.append(button(displayStopName(s.name)+code,()=>pick({type:'geoStop',id},true)));
      }
      body.append(list);}
    const links=[...new Set(group.flatMap(id=>state.stops.get(id)?.transfers??[]))].filter(id=>state.stops.has(id)&&!group.includes(id));
    if(links.length){const list=node('div','detail-list');list.append(node('div','inspect-subhead','Transfers listed in GTFS'));
      for(const id of links)list.append(button(displayStopName(state.stops.get(id).name),()=>pick({type:'geoStop',id},true)));body.append(list);}
    const nearby=state.nearby(group,links);
    if(nearby.length){
      const list=node('div','detail-list');
      list.append(node('div','inspect-subhead','Nearby stops · straight-line distance'));
      for(const {id,meters} of nearby){
        list.append(button(displayStopName(state.stops.get(id).name)+' · '+meters+' m',()=>pick({type:'geoStop',id},true)));
      }
      body.append(list);
    }
    if(!s.station&&!links.length&&group.length>1)body.append(node('p','','These boarding points share a diagram marker. Select one to see its routes and directions.'));
  }else if(s.type==='bundle'){
    title(s.road?'Routes on this section':'Shared section',number(s.ids.length)+' routes');
    const chips=node('div','chips');for(const id of s.ids)chips.append(chip(id));body.append(chips,node('p','','Select a route to highlight it and see its stops.'));
  }
}
const modeNames={0:'Tram',1:'Metro',2:'Rail',3:'Bus',4:'Ferry',5:'Cable tram',6:'Aerial lift',7:'Funicular',11:'Trolleybus',12:'Monorail'};
function routeMode(type){
  const v=type==null||type===''?-1:Number(type);
  return modeNames[v]||(v>=700&&v<900?'Bus':v>=100&&v<200?'Rail':v>=400&&v<500?'Urban rail':v>=900&&v<1000?'Tram':v>=1000&&v<1100?'Ferry':'Route');
}
function boardingRoutes(stop){
  const direct=new Set(stop.routes),connections=new Set();
  for(const r of state.stationRoutes.get(state.stationModel.byStop.get(stop.id)?.id)||[])if(!direct.has(r))connections.add(r);
  for(const target of stop.transfers)for(const r of state.stops.get(target)?.routes||[])if(!direct.has(r))connections.add(r);
  const sort=(a,b)=>(state.routes.get(a)?.rank??0)-(state.routes.get(b)?.rank??0);
  return [...[...direct].sort(sort).map(id=>({id,transfer:false})),...[...connections].sort(sort).map(id=>({id,transfer:true}))];
}
function renderRouteDetail(id,el,names,body,scroll){
  const r=state.routes.get(id),ps=state.patterns.get(id)||[];
  el.style.setProperty('--route-accent',colors(id));
  const h=node('h2','route-title');
  h.append(node('span','route-id-badge',r.code),document.createTextNode(' '+r.name));
  names.append(node('div','kicker route-kind',routeMode(r.type)),h);
  const caption=node('div','route-caption');
  caption.append(node('span','',number(ps.length)+(ps.length===1?' pattern':' patterns')));
  caption.append(button('Fit this route',()=>{
    if(state.mode==='diagram')diagram.fitRoute(id);
    else if(state.fallback)drawFallback.fitRoute(id);
    else geo?.fitRoute(id);
  },'text-btn fit-route'));
  names.append(caption);

  const controls=node('div','route-controls'),views=node('div','route-views');
  views.setAttribute('role','group');views.setAttribute('aria-label','Route map view');
  for(const [key,label] of [['diagram','Diagram'],['geo','Geographic']]){
    const tab=button(label,()=>showMode(key),'route-view');tab.dataset.routeView=key;
    tab.setAttribute('aria-pressed',String(state.mode===key));views.append(tab);
  }
  controls.append(views);
  body.append(controls);
  if(!ps.length){body.append(node('p','route-empty','This route has no usable stops in the feed.'));return;}

  const seq=node('ol','sequence route-timeline');seq.setAttribute('aria-label','Stops in travel order');
  const current=state.routePattern&&ps.includes(state.routePattern)?state.routePattern:ps[0];
  const selector=node('div','route-pattern');
  const label=node('label','route-pattern-label','Direction'),count=node('span','route-stop-count');
  const showCount=p=>{count.textContent=number(p.stops.length)+(p.stops.length===1?' stop':' stops');};
  label.append(count);showCount(current);
  const select=node('select','pattern-list');select.id='panelRoutePattern';
  label.htmlFor=select.id;
  for(const [i,p] of ps.entries()){
    const last=state.stops.get(p.stops.at(-1))?.name;
    const option=node('option','',(p.head||last||'Pattern '+(i+1))+' · '+number(p.stops.length)+' stops');
    option.value=String(i);select.append(option);
  }
  select.value=String(ps.indexOf(current));
  select.setAttribute('aria-label','Route pattern');
  selector.append(label,select);controls.append(selector);
  body.append(seq);

  const draw=p=>{
    const frag=document.createDocumentFragment();
    const activate=(id,button)=>{
      state.geoStop=id;
      for(const row of seq.querySelectorAll('[aria-current]'))row.removeAttribute('aria-current');
      button.setAttribute('aria-current','location');
      selectStopOnMap(id);mapOptions();
    };
    for(const [i,stopId] of p.stops.entries()){
      const stop=state.stops.get(stopId);if(!stop)continue;
      const li=node('li','timeline-stop'),name=button('',()=>activate(stopId,name),'timeline-name');
      const numberTag=node('span','stop-number',number(i+1)+'.');
      numberTag.setAttribute('aria-hidden','true');name.append(numberTag,node('span','',displayStopName(stop.name)));
      name.setAttribute('aria-label',displayStopName(stop.name));
      if(stopId===state.geoStop)name.setAttribute('aria-current','location');
      li.append(name);
      const badges=node('div','timeline-chips');
      badges.setAttribute('role','group');badges.setAttribute('aria-label','Routes at '+displayStopName(stop.name));
      for(const connection of boardingRoutes(stop)){
        const other=state.routes.get(connection.id);if(!other)continue;
        const b=chip(other.id);
        b.classList.toggle('is-current',other.id===id);
        b.classList.toggle('is-transfer',connection.transfer);
        b.setAttribute('aria-label','Open route '+other.code);
        b.title=other.name+(connection.transfer?' · Connection in GTFS':' · Serves this stop');
        badges.append(b);
      }
      if(badges.children.length)li.append(badges);
      frag.append(li);
    }
    seq.replaceChildren(frag);
  };
  select.onchange=()=>{
    state.routePattern=ps[+select.value];
    if(!state.routePattern.stops.includes(state.geoStop))state.geoStop=null;
    showCount(state.routePattern);draw(state.routePattern);seq.scrollTop=0;mapOptions();
  };
  draw(current);seq.scrollTop=scroll;
}
function save(data,mime,ext){
  const stem=(state.feed?.file||state.feed?.name||'arteri').replace(/(?:\.arteri\.json|\.zip)$/i,'').replace(/[^\p{L}\p{N}._-]+/gu,'-').slice(0,100)||'arteri';
  const href=URL.createObjectURL(new Blob([data],{type:mime})),a=node('a');a.href=href;a.download=stem+ext;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),2500);$('exportMenu').open=false;
}
let typography;
function svgTypography(){
  if(typography)return typography;
  const check=async path=>{
    const r=await fetch(new URL('../assets/fonts/'+path,import.meta.url));
    if(!r.ok)throw Error('PT Sans download failed');
    return r;
  };
  const face=async(style,weight)=>{
    const r=await check('PT_Sans-Web-'+style+'.ttf'),bytes=new Uint8Array(await r.arrayBuffer());
    let raw='';
    for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return '@font-face{font-family:"PT Sans";font-weight:'+weight+';src:url(data:font/ttf;base64,'+btoa(raw)+') format("truetype")}';
  };
  typography=Promise.all([face('Regular',400),face('Bold',700),check('OFL.txt').then(r=>r.text())])
    .then(([regular,bold,license])=>({css:regular+bold,license})).catch(()=>{typography=null;return null;});
  return typography;
}
$('exportMenu').addEventListener('toggle',()=>{if($('exportMenu').open&&state.layout)void svgTypography();});
$('saveSvg').onclick=async()=>{
  if(!state.layout)return;
  const feed=state.feed;
  const fonts=await svgTypography();
  if(feed===state.feed)save(diagram.svg(feed.name,fonts),'image/svg+xml','.svg');
};
$('saveMap').onclick=()=>{
  if(!state.layout)return;
  save(JSON.stringify({format:fmt,version:1,engine:ENGINE,feed:state.feed,layout:{...state.layout,styleConfig:diagramOptions().styleConfig},layoutRoutes:state.layoutRoutes,hidden:[...state.hidden],display:{mode:state.laneMode,grid:state.grid}}),'application/json','.arteri.json');
};
$('openFiles').onclick=()=>$('fileInput').click();$('useDemo').onclick=()=>demo().catch(e=>failed(e.message));
for(const [id,base] of [['fileInput',false],['baseInput',true]])$(id).onchange=e=>{
  const f=e.target.files[0];e.target.value='';void loadFile(f,base).catch(e=>field?.error(e.message));
};
$('fieldSearch').onclick=()=>{field?.close();togglePanel(true);$('search').focus();};
for(const ev of ['dragenter','dragover'])$('dropZone').addEventListener(ev,e=>{e.preventDefault();$('dropZone').classList.add('dragover');});
$('dropZone').addEventListener('dragleave',e=>{if(!$('dropZone').contains(e.relatedTarget))$('dropZone').classList.remove('dragover');});
$('dropZone').addEventListener('drop',e=>{e.preventDefault();$('dropZone').classList.remove('dragover');const f=e.dataTransfer.files[0];void loadFile(f,!!f?.name.toLowerCase().endsWith('.json')).catch(e=>field?.error(e.message));});
$('panelToggle').onclick=()=>togglePanel($('panelToggle').getAttribute('aria-expanded')!=='true');
$('themeToggle').onclick=()=>theme(!state.dark);
for(const btn of document.querySelectorAll('[data-mode]'))btn.onclick=()=>showMode(btn.dataset.mode);
for(const btn of document.querySelectorAll('[data-lanes]'))btn.onclick=()=>{
  state.laneMode=btn.dataset.lanes;diagramControls();mapOptions();
  try{localStorage.setItem('arteri-lanes',state.laneMode);}catch(_){}
};
$('gridToggle').onclick=()=>{
  state.grid=!state.grid;diagramControls();mapOptions();
  try{localStorage.setItem('arteri-grid',state.grid?'on':'off');}catch(_){}
};
for(const btn of document.querySelectorAll('[data-list]'))btn.onclick=()=>{
  state.list=btn.dataset.list;for(const x of document.querySelectorAll('[data-list]'))x.setAttribute('aria-pressed',String(x===btn));
  $('search').placeholder=state.list==='routes'?'Find a route':'Find a stop';$('search').setAttribute('aria-label','Search '+state.list);$('search').value='';$('entries').scrollTop=0;renderList();
};
$('search').oninput=()=>{$('entries').scrollTop=0;renderList();};
$('filterMatches').onclick=()=>{const keep=new Set(matchingRoutes().map(r=>r.id));if(!keep.size)return;state.hidden=new Set(state.feed.routes.map(r=>r.id).filter(id=>!keep.has(id)));handleVisibility();};
$('restoreRoutes').onclick=()=>{state.hidden.clear();handleVisibility();};
$('buildShown').onclick=()=>recompileVisible();
$('cancelCompile').onclick=()=>{++state.id;worker?.terminate();worker=null;state.workerHasFeed=false;state.busy=false;clearPreview();phase('Stopped · you can open or re-layout a network','');resultState();};
$('labelsToggle').onclick=()=>{state.labels=!state.labels;$('labelsToggle').textContent=state.labels?'Labels on':'Labels off';$('labelsToggle').setAttribute('aria-pressed',String(state.labels));mapOptions();};
$('aboutButton').onclick=()=>$('about').showModal();
$('about').addEventListener('click',e=>{if(e.target===$('about'))$('about').close();});
for(const view of document.querySelectorAll('.maplayer'))for(const event of ['pointerdown','wheel','keydown'])view.addEventListener(event,clearFlash,{passive:true});
$('northUp').onclick=()=>geo?.map?.easeTo({bearing:0,pitch:0,duration:220});
$('settingsToggle').onclick=()=>field?.toggleSettings();
const styleMenu=$('mapStyle');
for(const [key,design] of Object.entries(designs))styleMenu.add(new Option(design.name,key));
function selectDesign(design,repaint=true){
  const rebuild=designKey(state.styleConfig)!==designKey(design);
  state.styleConfig=design;
  const key=Object.keys(designs).find(key=>JSON.stringify(designs[key])===JSON.stringify(design));
  const custom=styleMenu.querySelector('option[value="custom"]');
  if(custom)custom.remove();
  if(!key)styleMenu.add(new Option(design.name,'custom'));
  styleMenu.value=key??'custom';
  if(!repaint)return;
  mapOptions();
  if(rebuild&&state.feed){
    state.full=null;
    buildSchematic('relayout',state.layoutRoutes);
  }
}
styleMenu.onchange=()=>{if(designs[styleMenu.value])selectDesign(designs[styleMenu.value]);};
$('importStyle').onclick=()=>$('styleInput').click();
$('styleInput').onchange=async event=>{
  try{
    const file=event.target.files[0];if(!file)return;
    if(file.size>65536)throw Error('Choose a map style JSON file under 64 KiB.');
    selectDesign(normalizeDesign(JSON.parse(await file.text())));
  }catch(e){phase(e.message,'error');}
  finally{event.target.value='';}
};

document.addEventListener('keydown',e=>{if(e.key!=='Escape'||$('about').open)return;if(state.selection)pick(null);field?.close();togglePanel(false);$('exportMenu').open=false;});
if(document.fonts)Promise.allSettled([400,700].map(weight=>document.fonts.load(weight+' 16px "PT Sans"')))
  .then(()=>{diagram.draw();drawFallback.draw();});
const fieldView=()=>state.fallback?drawFallback:geo;
const geographic=async()=>{if(state.mode!=='geo'||!state.fallback&&!geo?.map)await showMode('geo');field?.overlay();};
field=fieldTools({
  feed:()=>state.feed,route:id=>state.routes.get(id),selectedRoute:()=>state.focus?{...state.routes.get(state.focus),pattern:state.routePattern?.key}:null,
  dark:()=>state.dark,setTheme:theme,mode:()=>state.mode,about:()=>$('about').showModal(),
  closeMapPanels:keepSelection=>{togglePanel(false);if(!keepSelection)pick(null);},status:(t,e)=>phase(t,e?'error':'ready'),
  geographic,center:(xy,zoom)=>{const v=fieldView(),cur=v?.getView();if(cur)v.setView({center:xy,metersPerPixel:zoom?Math.min(cur.metersPerPixel,metersPerPixel(xy[1],16)):cur.metersPerPixel});field?.overlay();},
  scale:()=>fieldView()?.getView()?.metersPerPixel,
  project:xy=>{const v=fieldView();return state.fallback&&v?.layout?.reference?v.toScreen(diagramPoint(xy,v.layout.reference)):v?.toScreen(xy);},
  fitDraft:points=>{
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]),lo=[Math.min(...xs),Math.min(...ys)],hi=[Math.max(...xs),Math.max(...ys)];
    if(!state.fallback)geo?.map?.fitBounds([lo,hi],{padding:45,maxZoom:17});
    else drawFallback.setView({center:lo.map((x,i)=>(x+hi[i])/2),metersPerPixel:Math.max(1,Math.max(hi[0]-lo[0],hi[1]-lo[1])*111320/Math.max(80,Math.min(drawFallback.width,drawFallback.height)*.7))});
    field?.overlay();
  },
  labels:()=>state.labels,toggleLabels:()=>$('labelsToggle').click(),color:colors,canExport:()=>!!state.layout, pickStop:id=>pick({type:'geoStop',id},true),layers:()=>layers,importing:()=>reading,loadDemo:demo,
  toggleLayer:id=>updateLayers(layers.map(l=>l.id===id?{...l,enabled:l.enabled===false}:l)),
  removeLayer:id=>updateLayers(layers.filter(l=>l.id!==id)),restoreLayer:l=>updateLayers([...layers.filter(q=>q.id!==l.id),l]),
  addDraftLayer:(draft,feed)=>{const id='draft-'+draft.id;return updateLayers([...layers.filter(l=>l.id!==id),{id,draftId:draft.id,feed,label:draft.name||feed.name,enabled:true}]);}
});
drawFallback.events.move=()=>field?.overlay();
drawFallback.events.tap=(x,y)=>{
  if(state.mode!=='geo'||!state.fallback)return false;
  const {cam,layout}=drawFallback;if(!cam||!layout?.reference)return false;
  return field.tap(geographicPoint([(x-cam.x)/cam.k,(y-cam.y)/cam.k],layout.reference));
};
theme(state.dark);diagramControls();resultState();
void (async()=>{
  const saved=await restoreLocal('layers').catch(()=>null);
  if(state.feed||reading)return;
  if(saved?.version===1&&Array.isArray(saved.layers)&&saved.layers.some(l=>l.enabled!==false&&l.feed))await updateLayers(saved.layers,false);
  else await demo();
})().catch(e=>failed(e.message));
