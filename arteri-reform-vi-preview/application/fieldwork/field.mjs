import {RideMatcher,ground,bearing,angleDiff,validXY,pathMeasure} from './ride-geometry.mjs';
import {displayStopName} from '../app/display-names.mjs';
import {restoreLocal,saveLocal} from '../storage/storage.mjs';
import {makeDraft,recordFix,addDraftStop,cleanTrace,placeDraftStops,draftTables,draftNetwork,isDraft} from './field-data.mjs';

const SVG='http://www.w3.org/2000/svg',$=id=>document.getElementById(id);
const el=(t,c='',text)=>{const n=document.createElement(t);if(c)n.className=c;if(text!=null)n.textContent=text;return n;};
const svg=(t,attrs={})=>{const n=document.createElementNS(SVG,t);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);return n;};
function glyph(name){
  const n=svg('svg',{'aria-hidden':'true'}),u=svg('use',{href:'#i-'+name});n.append(u);return n;
}
function btn(label,act,opts={}){
  const b=el('button','field-button'+(opts.primary?' field-primary':'')+(opts.css?' '+opts.css:''));b.type='button';
  if(opts.icon)b.append(glyph(opts.icon));
  b.append(document.createTextNode(label));b.onclick=act;if(opts.disabled)b.disabled=true;
  if(opts.pressed!=null)b.setAttribute('aria-pressed',String(opts.pressed));
  return b;
}
function textInput(label,key,value,apply,type='text',limit=85){
  const l=el('label','',label),b=el('input');b.type=type;b.name=key;b.value=value??'';
  if(type==='text')b.maxLength=limit;
  b.oninput=()=>apply(b.value);l.append(b);return l;
}
const row=(...items)=>{const n=el('div','field-row');n.append(...items);return n;};
function line(title,detail,tag,...actions){
  const n=el('div','field-line'),desc=el('div','field-line-main');
  if(tag)n.append(el('span','field-label',tag));
  desc.append(el('b','',title));if(detail)desc.append(el('small','',detail));n.append(desc,...actions);return n;
}
function card(icon,title,detail){
  const n=el('div','fcard'),top=el('div','fcard-top'),symbol=el('span','fcard-icon'),desc=el('div');
  symbol.append(glyph(icon));desc.append(el('h3','',title));if(detail)desc.append(el('p','',detail));top.append(symbol,desc);n.append(top);return n;
}
const metres=n=>!Number.isFinite(n)?'—':n>=1000?(n/1000).toFixed(n>=10000?1:2)+' km':Math.round(n)+' m';
const pad=n=>String(n).padStart(2,'0');
const elapsed=t=>pad(Math.floor(t/60000))+':'+pad(Math.floor(t/1000)%60);
function localDate(now,zone){
  const p=Object.fromEntries(new Intl.DateTimeFormat('en',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:zone}).formatToParts(now).map(p=>[p.type,p.value]));
  return {date:[p.year,p.month,p.day].join('-'),time:p.hour+':'+p.minute};
}
const href=()=>location.origin+'/';
function download(data,type,name){
  const url=URL.createObjectURL(new Blob([data],{type}));
  const a=el('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
}
const safeName=s=>(s.trim().replace(/[^\p{L}\p{N}._-]+/gu,'-').slice(0,55)||'arteri-route');
const fixes=p=>({
  xy:[p.coords.longitude,p.coords.latitude],accuracy:p.coords.accuracy,ts:p.timestamp,
  heading:p.coords.heading,speed:p.coords.speed
});

export function fieldTools(api){
  let lensStop=null,sheetLevel=1,tool='map',folded=false,fix=null,gpsError='',watch=null,centerNext=false,follow=false,tracked=false,tracking=null,lock=null;
  let matcher=null,model=null,matchTimer=0,drawQueued=false,stream=null,lensEpoch=0,heading=null,lensCamera='',lensTimer=0,lastRenderKey='';
  let drafts=[],draft=null,loaded=false,storageError='',saveTimer=0,write=Promise.resolve(),rec=null,edit=null,wake=null,msgTimer=0;
  const purposes=new Set(),geo=navigator.geolocation,phone=matchMedia('(max-width: 680px)');
  const headingEvents=['deviceorientationabsolute','deviceorientation'];
  const title={
    ride:['ride','GPS trip tracking','Track your ride'],
    record:['record','Route workspace','Record a route'],
    lens:['lens','Nearby camera','Find a stop'],
    layers:['settings','Arteri','Settings']
  };
  function info(text,error=false){
    const n=$('fieldMessage');n.textContent=text;n.hidden=!text;n.dataset.tone=error?'error':'info';
    clearTimeout(msgTimer);if(text&&!error)msgTimer=setTimeout(()=>{n.hidden=true;},3800);
  }
  function status(text,error=false){if(tool!=='map')info(text,error);else api.status?.(text,error);}
  function toolState(){
    for(const b of $('fieldDock').querySelectorAll('button')){
      if(b.dataset.field===tool)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
      b.classList.toggle('is-active',b.dataset.field==='ride'&&tracked||b.dataset.field==='record'&&!!rec||b.dataset.field==='lens'&&!!stream);
    }
  }
  function setLevel(level){
    sheetLevel=level;folded=level===0;
    const panel=$('fieldSheet'),grip=$('fieldGrip');
    panel.dataset.level=String(level);
    panel.classList.toggle('field-folded',folded);
    grip.setAttribute('aria-expanded',String(!folded));
  }
  function fold(on){setLevel(on?0:1);}
  function updateSettings(){
    $('saveSvg').disabled=$('saveMap').disabled=!api.canExport();
  }
  function open(which){
    if(!title[which])which='map';
    if(which!=='record')edit=null;
    if(which!=='lens'){closeLens();setPurpose('lens',false);}
    tool=which;toolState();info('');
    $('settingsToggle').setAttribute('aria-pressed',String(which==='layers'));
    $('fieldSheet').hidden=tool==='map';$('fieldTapTip').hidden=!edit;
    if(which!=='layers')$('settingsActions').append($('mapStyleControls'),$('exportMenu'));
    if(tool==='map'){overlay();return;}
    api.closeMapPanels(which==='layers');
    const [icon,kicker,head]=title[which];$('fieldEmblem').replaceChildren(glyph(icon));$('fieldEyebrow').textContent=kicker;
    $('fieldHeading').textContent=head;fold(false);
    render();overlay();
  }
  function render(){
    if(tool==='map')return;
    const body=$('fieldBody'),y=body.scrollTop,items=tool==='ride'?rideView():tool==='record'?recordView():tool==='lens'?lensView():layerView();
    body.replaceChildren(...items);body.scrollTop=y;
  }
  function setPurpose(type,on){
    if(on)purposes.add(type);else purposes.delete(type);
    if(!purposes.size&&watch!=null){geo?.clearWatch(watch);watch=null;}
    if(purposes.size&&watch==null){
      gpsError='';
      if(!geo||!isSecureContext){gpsError='GPS requires a secure browser tab.';return;}
      watch=geo.watchPosition(receive,onGPSError,{enableHighAccuracy:true,maximumAge:1500,timeout:13000});
    }
  }
  function onGPSError(e){
    gpsError=e.code===1?'Location access is blocked. Allow GPS in your browser settings or open Arteri in its own tab.':
      e.code===3?'GPS is taking longer than expected. Try closer to a window.':'GPS is temporarily unavailable.';
    if(e.code===1&&watch!=null){geo.clearWatch(watch);watch=null;}
    if(rec)$('captureStatus').textContent=e.code===1?'GPS blocked':'Waiting for GPS';
    if(tool==='ride'||tool==='lens'||tool==='record'&&!rec)render();
    drawLens();
  }
  const fresh=()=>fix&&Date.now()-fix.ts<30000;
  function receive(position){
    const next=fixes(position);
    if(!validXY(next.xy)||!Number.isFinite(next.accuracy))return;
    fix=next;gpsError='';
    if(centerNext||follow){api.center(fix.xy,centerNext);centerNext=false;}
    if(purposes.has('locate'))setPurpose('locate',false);
    if(tracked)updateRide();
    if(rec&&!document.hidden){
      const was=draft.stops.length;
      if(recordFix(draft,fix,rec)){
        queueStore();rec.preview=null;
        if(draft.stops.length!==was&&tool==='record'&&!document.activeElement?.matches('input'))render();
      }
      captureUI();
    }
    if(tool==='lens'){
      if(!stream)render();
      if(stream)drawLens();
    }
    overlay();
  }
  async function locate(){
    await api.geographic();
    if(fresh()){api.center(fix.xy,true);overlay();return;}
    centerNext=true;setPurpose('locate',true);
    if(gpsError)status(gpsError,true);else status('Waiting for your GPS position…');
  }
  async function startRide(selected=null){
    if(!api.feed()){status('Add a GTFS layer first.',true);return;}
    lock=selected;tracked=true;tracking=null;centerNext=true;follow=false;lastRenderKey='';
    open('ride');toolState();
    void api.geographic();
    setPurpose('ride',true);
    if(fresh())updateRide();
    render();
  }
  function stopRide(){
    tracked=false;follow=false;centerNext=false;tracking=null;matcher=null;lock=null;setPurpose('ride',false);
    if(!purposes.size)fix=null;
    toolState();render();overlay();
  }
  function updateRide(){
    if(!fix||!tracked||Date.now()-matchTimer<650&&lastRenderKey)return;
    matchTimer=Date.now();
    const feed=api.feed();
    if(!feed)return;
    if(feed!==model||!matcher){model=feed;matcher=new RideMatcher(feed);}
    tracking=matcher.update(fix,lock);
    if(tool==='ride'){
      const k=JSON.stringify([tracking.status,tracking.match?.pattern,tracking.match?.current,tracking.match?.next,
        Math.round((tracking.match?.remaining||0)/25),tracking.candidates.map(c=>c.pattern),Math.round(fix.accuracy/5)]);
      if(lastRenderKey!==k){lastRenderKey=k;render();}
    }
  }
  function rideView(){
    const out=[];
    if(!tracked){
      const b=card('ride','Which bus am I on?','Match your movement to the loaded GTFS routes and follow each stop in order.');
      b.append(row(btn('Start tracking',()=>startRide(),{primary:true,icon:'locate',css:'wide',disabled:!api.feed()})));out.push(b);
      const selected=api.selectedRoute();
      if(selected)out.push(row(btn('Track '+selected.code,()=>startRide({route:selected.id,pattern:selected.pattern}),{icon:'ride'})));
      out.push(el('small','','Uses your phone’s GPS. Live bus positions and arrival times are not part of GTFS Schedule.'));
      return out;
    }
    const meta=el('div','field-meta'),dot=el('i','field-dot');dot.dataset.on=String(fresh());meta.append(dot,el('span','',fresh()?'GPS · ±'+metres(fix.accuracy):'Waiting for GPS'));out.push(meta);
    if(gpsError)out.push(card('locate','Location unavailable',gpsError));
    const m=tracking?.match;
    if(m){
      const r=api.route(m.route),at=m.current>=0?m.stops[m.current].name:null;
      const next=m.next>=0?m.stops[m.next]:null;
      const b=card('ride',(r?.code??'Route')+' · '+(m.head||r?.name||'Route'),
        lock?(m.estimated?'Selected pattern · approximate path':'Selected pattern'):'Likely route from GPS');
      const h=el('div','field-list');
      if(at)h.append(line(at,'At stop','Now'));
      if(next)h.append(line(next.name,metres(m.remaining)+' along the route','Next'));
      if(!next)h.append(el('small','','No further stop in this pattern.'));
      const sequence=el('details','');const summary=el('summary','','All '+m.stops.length+' stops');sequence.append(summary);
      const list=el('div','field-list');
      m.stops.forEach((s,i)=>{
        const label=i===m.current?'At stop':i===m.next?'Next':i<m.passed?'Passed':'Ahead';
        const item=line(displayStopName(s.name),label,String(i+1));
        if(i===m.next)item.firstElementChild.dataset.next='true';list.append(item);
      });
      sequence.append(list);h.append(sequence);b.append(h);out.push(b);
    }else if(tracking){
      const {status:s,candidates}=tracking;
      const copy=s==='inaccurate'?['GPS signal is too broad','Wait for better accuracy to match a route.']:
        s==='no-match'?['No nearby match','Check which GTFS layers are on, or record this route.']:
        s==='direction'?['Which direction?','Several patterns still fit your position. Choose the headsign you see.']:
        ['Checking shared roads','Several routes can travel on the same street. Choose one or let the match improve as you move.'];
      out.push(card('ride',...copy));
      const list=el('div','field-list');
      for(const c of candidates){
        const r=api.route(c.route);
        list.append(line(c.head||r?.name||'Route',r?.sourceLabel||r?.name,r?.code,
          btn('Use',()=>{lock={route:c.route,pattern:lock?.route?c.pattern:null};lastRenderKey='';updateRide();render();},{css:'field-action'})));
      }
      if(candidates.length)out.push(list);
    }else out.push(card('ride','Looking for your route','The next few GPS readings help distinguish routes sharing the same street.'));
    out.push(row(btn('Center',()=>{if(fix)api.center(fix.xy,true);},{icon:'locate',disabled:!fix}),
      btn('Follow',()=>{follow=!follow;if(fix&&follow)api.center(fix.xy,true);render();},{pressed:follow,disabled:!fix}),
      ...(lock?[btn('Auto-match',()=>{lock=null;lastRenderKey='';updateRide();render();})]:[]),
      btn('Stop',stopRide)));
    return out;
  }

  function snapshot(clear=false){
    if(clear){clearTimeout(saveTimer);saveTimer=0;}
    const state={version:1,selected:draft?.id??null,drafts:structuredClone(drafts)};
    write=write.catch(()=>{}).then(()=>saveLocal('drafts',state)).then(()=>{storageError='';},e=>{storageError=e.message||'Could not save files on this device.';});
    return write;
  }
  function queueStore(){
    if(saveTimer)return;
    saveTimer=setTimeout(()=>{saveTimer=0;void snapshot();},1400);
  }
  function newDraft(){
    draft=makeDraft();drafts.push(draft);edit=null;queueStore();render();overlay();return draft;
  }
  function selectDraft(d){
    draft=d;edit=null;queueStore();render();overlay();
  }
  function armEdit(type,n=null){
    if(!draft)newDraft();
    edit={type,n};if(type==='vertex')edit.type='select-vertex';
    if(type==='stop'||type==='path'||type==='move-stop'||type==='vertex')void api.geographic();
    fold(true);tip();overlay();
  }
  function tip(){
    const tips={path:'Tap the map to add points.',stop:'Tap the map to name a new stop.', 'move-stop':'Tap the new position for this stop.',
      'select-vertex':'Tap an existing route point.', 'move-vertex':'Tap the new position for this point.'};
    const n=$('fieldTapTip');n.hidden=!edit||tool!=='record';n.textContent=tips[edit?.type]??'';
  }
  function tap(xy){
    if(!validXY(xy)||tool!=='record'||!draft||!edit||rec)return false;
    const {type,n}=edit;
    if(type==='path'){
      if(draft.points.length<25000&&(!draft.points.length||ground(draft.points.at(-1).xy,xy)>2))draft.points.push({xy,ts:null,accuracy:null});
    }
    if(type==='stop'){
      if(draft.stops.length<500)addDraftStop(draft,xy);
      edit=null;fold(false);render();
    }
    if(type==='move-stop'){
      const s=draft.stops.find(s=>s.id===n);if(s){s.xy=xy;s.hint=null;}
      edit=null;fold(false);render();
    }
    if(type==='select-vertex'){
      const best=draft.points.reduce((a,p,i)=>ground(p.xy,xy)<a.d?{i,d:ground(p.xy,xy)}:a,{i:-1,d:130});
      if(best.i>=0)edit={type:'move-vertex',n:best.i};
      tip();overlay();return true;
    }
    if(type==='move-vertex'){
      if(draft.points[n])draft.points[n].xy=xy;
      edit=null;fold(false);render();
    }
    queueStore();tip();overlay();return true;
  }
  async function screenStayOn(){
    if(!rec||!navigator.wakeLock||document.hidden||wake)return;
    try{const w=await navigator.wakeLock.request('screen');if(rec){wake=w;w.addEventListener('release',()=>{if(wake===w)wake=null;});}else await w.release();}catch{}
  }
  function startRecord(){
    if(!draft||draft.points.length||draft.stops.length)newDraft();
    draft.mode='gps';Object.assign(draft,localDate(Date.now(),draft.zone));edit=null;
    rec={at:Date.now(),distance:0,dwell:null,preview:null};
    void api.geographic();centerNext=true;setPurpose('record',true);
    toolState();captureUI();render();if(phone.matches)fold(true);
    queueStore();void screenStayOn();overlay();
  }
  function captureUI(){
    $('fieldCapture').hidden=!rec;
    if(!rec)return;
    $('captureStatus').textContent=elapsed(Date.now()-rec.at)+' · '+(gpsError?'GPS unavailable':draft.points.length?metres(rec.distance):'Waiting for GPS');
    $('captureMark').disabled=!fresh()||fix.accuracy>65;
  }
  function markHere(){
    if(!rec||!fresh()||fix.accuracy>65)return;
    if(draft.stops.length>=500){status('This draft already has 500 stops.',true);return;}
    if(!draft.points.length)recordFix(draft,fix,rec);
    const close=[...draft.stops].reverse().find(s=>s.suggested&&ground(s.xy,fix.xy)<38&&Math.abs(s.ts-fix.ts)<90000);
    if(close){close.suggested=false;close.name='Stop '+(draft.stops.indexOf(close)+1);close.hint=rec.distance;}
    else if(!draft.stops.some(s=>!s.suggested&&ground(s.xy,fix.xy)<14&&Math.abs(s.ts-fix.ts)<18000))
      addDraftStop(draft,fix.xy,fix.ts,false,rec.distance);
    queueStore();overlay();
    if(tool==='record'){render();if(!folded)info('Stop marked on this route.');}
  }
  function finishRecord(){
    if(!rec)return;
    rec=null;wake?.release().catch(()=>{});wake=null;setPurpose('record',false);
    captureUI();open('record');fold(false);queueStore();overlay();
    info(draft.points.length>=2?'Recording saved as a draft. Review the stops before adding it to the map.':'No usable GPS track yet. You can extend this draft by tapping the map.');
  }
  function draftChange(k,value){draft[k]=value;queueStore();if(k==='color')overlay();}
  function draftView(d){
    const nodes=[];
    const form=el('div','field-form'),meta=el('div','r-meta');
    meta.append(textInput('Route code','code',d.code,v=>draftChange('code',v),'text',18),textInput('Color','color','#'+d.color,v=>draftChange('color',v.slice(1)),'color'));
    form.append(meta,textInput('Route name','name',d.name,v=>draftChange('name',v)));
    const time=el('div','r-time');
    time.append(textInput('Service date','date',d.date,v=>draftChange('date',v),'date'),textInput('Start time','time',d.time,v=>draftChange('time',v),'time'));
    const details=el('details','');details.append(el('summary','','GTFS service date and time'),time,
      textInput('Time zone','zone',d.zone,v=>draftChange('zone',v),'text',80),
      el('small','','The export includes one trip for this date. Times based on the recording or estimated from the line are marked approximate.'));
    form.append(details);nodes.push(form);
    const coords=d.points.map(p=>p.xy);
    const stats=pathMeasure(coords);
    nodes.push(el('div','field-meta',d.points.length+' path points · '+metres(stats.total)+' · '+d.stops.filter(s=>!s.suggested).length+' confirmed stops'));
    if(d.issues)nodes.push(el('small','','GPS gaps: '+d.issues+'. Review the connecting segments before using this draft.'));
    nodes.push(row(btn('Draw path',()=>armEdit('path'),{icon:'edit',pressed:edit?.type==='path'}),
      btn('Place stop',()=>armEdit('stop'),{icon:'pin',pressed:edit?.type==='stop'})));
    nodes.push(row(btn('Move point',()=>armEdit('vertex'),{disabled:!d.points.length}),
      btn('Undo last point',()=>{d.points.pop();queueStore();render();overlay();},{disabled:!d.points.length}),
      ...(d.points.length>1?[btn('Fit draft',()=>{void api.geographic().then(()=>api.fitDraft(d.points.map(p=>p.xy)));})]:[])));
    if(d.stops.length){
      const list=el('div','field-list'),ordered=placeDraftStops(d,stats,true);
      ordered.forEach((s,i)=>{
        const frame=el('div','fcard'),input=el('input','field-stop-name');
        input.type='text';input.value=s.name;input.maxLength=100;input.setAttribute('aria-label','Stop name '+(i+1));
        input.oninput=()=>{d.stops.find(a=>a.id===s.id).name=input.value;queueStore();};
        frame.append(el('small','',s.suggested?'Possible stop · detected from a pause':'Stop '+(i+1)+(s.off>110?' · off the route':'')),input);
        const buttons=[];
        if(s.suggested)buttons.push(btn('Confirm',()=>{const t=d.stops.find(a=>a.id===s.id);t.suggested=false;if(t.name==='Possible stop')t.name='Stop '+(i+1);queueStore();render();overlay();},{primary:true}));
        buttons.push(btn('Move',()=>armEdit('move-stop',s.id),{icon:'pin'}),btn('Remove',()=>{
          const old=d.stops,removed=old.findIndex(a=>a.id===s.id);
          if(removed>=0)d.stops=old.filter(a=>a.id!==s.id);
          queueStore();render();overlay();
          const msg=$('fieldMessage');clearTimeout(msgTimer);msg.hidden=false;msg.dataset.tone='info';msg.replaceChildren(el('span','','Stop removed. '),
            btn('Undo',()=>{d.stops.splice(removed,0,old[removed]);queueStore();render();overlay();info('Stop restored.');}));
        }));
        frame.append(row(...buttons));list.append(frame);
      });
      nodes.push(list);
    }
    nodes.push(row(btn(d.savedAt?'Update map layer':'Save to map',saveDraftLayer,{primary:true,icon:'check',css:'wide'}),
      btn('Export GTFS',exportDraft,{icon:'upload'})),
      row(btn('Back up editable draft',()=>download(JSON.stringify({format:'arteri-route',version:1,draft:d}),'application/json',safeName(d.code)+'.arteri-route.json'))));
    return nodes;
  }
  function recordView(){
    if(!loaded)return [card('record','Opening your drafts','Restoring saved routes from this device.')];
    if(rec){
      return [card('record','Recording route','Keep Arteri open. Tap Mark stop at boarding points; longer pauses may be suggested for review.'),
        row(btn('Mark stop',markHere,{icon:'pin',disabled:!fresh()||fix.accuracy>65}),btn('Finish recording',finishRecord,{primary:true,css:'wide'}))];
    }
    const n=card('record','Build a route','Record a ride, then check the line and name its stops. You can also draw directly on the map.');
    n.append(row(btn('Start recording',startRecord,{primary:true,icon:'record',css:'wide'}),
      btn(draft?'New draft':'Draw a route',()=>{newDraft();armEdit('path');},{icon:'edit'})));
    const out=[n];
    if(drafts.length>1){
      const select=el('select');select.setAttribute('aria-label','Saved drafts');
      for(const [i,d] of drafts.entries()){
        const option=new Option(d.name||d.code||'Untitled route '+(i+1),d.id);select.add(option);
      }
      select.value=draft?.id??'';select.onchange=()=>{const d=drafts.find(d=>d.id===select.value);if(d)selectDraft(d);};
      const frame=el('div','field-form');frame.append(select);out.push(frame);
    }
    if(draft)out.push(...draftView(draft));
    out.push(row(btn('Open editable draft',()=>$('draftInput').click())));
    if(storageError)out.push(el('small','','Device storage is unavailable. Export a backup to keep this draft.'));
    return out;
  }
  async function saveDraftLayer(){
    const current=draft;
    try{
      const feed=draftNetwork(current,href());
      await api.addDraftLayer(current,feed);
      current.savedAt=Date.now();await snapshot(true);overlay();
      if(tool==='record')render();
      info(storageError?'Added to this session. Export a backup to keep it.':'Saved to your map and kept editable on this device.',!!storageError);
    }catch(e){info(e.message,true);}
  }
  async function exportDraft(){
    try{
      const tables=draftTables(draft,href());
      await import('../vendor/fflate.js');
      const zip=globalThis.fflate,encoder=new TextEncoder();
      const files=Object.fromEntries(Object.entries(tables).map(([k,v])=>[k+'.txt',encoder.encode(v)]));
      download(zip.zipSync(files,{level:6}),'application/zip',safeName(draft.code)+'.gtfs.zip');
      info('GTFS ZIP exported.');
    }catch(e){info(e.message,true);}
  }

  let nearCache=null;
  function closeLens(){
    ++lensEpoch;clearTimeout(lensTimer);lensTimer=0;
    for(const type of headingEvents)window.removeEventListener(type,onHeading);
    if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}
    $('lensVideo').srcObject=null;
    if($('lensView').open)$('lensView').close();
    heading=null;lensStop=null;lensCamera='';toolState();
  }
  function nearby(){
    if(!fix||!fresh())return [];
    const feed=api.feed(),key=fix.xy.join(',');
    if(nearCache?.feed===feed&&nearCache.key===key)return nearCache.items;
    const items=(feed?.stops||[]).flatMap(s=>{
      const d=ground(s.xy,fix.xy);
      return d<1000?[{stop:s,d,direction:bearing(fix.xy,s.xy)}]:[];
    }).sort((a,b)=>a.d-b.d).slice(0,60);
    nearCache={feed,key,items};return items;
  }
  function stopInMap(id){
    closeLens();setPurpose('lens',false);open('map');
    void api.geographic().then(()=>api.pickStop(id));
  }
  function lensView(){
    const main=card('lens','Point your phone at a stop','See nearby halte, route codes and distance over the camera. This uses the coordinates in your enabled layers.');
    main.append(row(btn('Start camera + GPS',startLens,{primary:true,icon:'lens',css:'wide',disabled:!api.feed()})));
    const out=[main];
    if(gpsError)out.push(card('locate','GPS status',gpsError));
    if(!fresh())out.push(row(btn('Find nearby on the map',()=>{setPurpose('lens',true);render();},{icon:'locate',disabled:!api.feed()})));
    else{
      const list=el('div','field-list'),positions=nearby().slice(0,7);
      out.push(el('div','field-meta',positions.length?'Stops near you · GPS ±'+metres(fix.accuracy):'No loaded stops within 1 km.'));
      for(const {stop:s,d,direction} of positions){
        const dd=['N','NE','E','SE','S','SW','W','NW'][Math.round(direction/45)%8],routes=s.routes.map(id=>api.route(id)?.code).filter(Boolean);
        list.append(line(displayStopName(s.name),metres(d)+' '+dd+(routes.length?' · '+routes.slice(0,6).join(' / '):''),null,
          btn('Map',()=>stopInMap(s.id),{css:'field-action'})));
      }
      out.push(list);
    }
    out.push(el('small','','Pins are approximate. Phone sensors do not identify a sign or confirm which bus is arriving.'));
    if(window.self!==window.top){
      const a=el('a','field-button','Open in a new tab for sensors');a.href=location.href;a.target='_blank';a.rel='noopener';out.push(row(a));
    }
    return out;
  }
  async function startLens(){
    if(!navigator.mediaDevices?.getUserMedia||!isSecureContext){info('Camera requires a secure browser tab. Nearby stops still work with GPS.',true);return;}
    const generation=++lensEpoch;
    $('lensView').showModal();lensCamera='Starting camera…';
    if(typeof window.DeviceOrientationEvent?.requestPermission==='function'){
      // Safari requires a direct user gesture before prompting for heading.
      try{void Promise.resolve(DeviceOrientationEvent.requestPermission(true)).catch(()=>{});}catch{}
    }
    for(const type of headingEvents)window.addEventListener(type,onHeading);
    setPurpose('lens',true);
    drawLens();
    try{
      const video=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280}}});
      if(generation!==lensEpoch||!$('lensView').open){video.getTracks().forEach(t=>t.stop());return;}
      stream=video;$('lensVideo').srcObject=video;
      await $('lensVideo').play();
      if(generation!==lensEpoch)return;
      lensCamera='';toolState();drawLens();
    }catch(e){
      if(generation!==lensEpoch)return;
      if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;$('lensVideo').srcObject=null;}
      lensCamera=e.name==='NotAllowedError'?'Camera access is blocked':'No camera is available';
      toolState();drawLens();
    }
  }
  function onHeading(e){
    let next=null,pitch=0;
    if(Number.isFinite(e.beta)&&Number.isFinite(e.gamma)){
      const b=e.beta*Math.PI/180,g=e.gamma*Math.PI/180;
      const vert=-Math.cos(b)*Math.cos(g),flat=Math.sqrt(Math.max(0,1-vert*vert));
      pitch=Math.atan2(vert,flat)*180/Math.PI;
      if(e.absolute&&Number.isFinite(e.alpha)&&flat>.34){
        const a=e.alpha*Math.PI/180;
        const x=-Math.cos(a)*Math.sin(g)-Math.sin(a)*Math.sin(b)*Math.cos(g);
        const y=-Math.sin(a)*Math.sin(g)+Math.cos(a)*Math.sin(b)*Math.cos(g);
        next=(Math.atan2(x,y)*180/Math.PI+360)%360;
      }
    }
    if(Number.isFinite(e.webkitCompassHeading)&&e.webkitCompassAccuracy!==-1&&Math.abs(pitch)<67)
      next=e.webkitCompassHeading;
    if(next!=null&&Number.isFinite(next)){
      heading={direction:heading?(heading.direction+angleDiff(next,heading.direction)*.40+360)%360:next,pitch};
      if(!lensTimer)lensTimer=setTimeout(()=>{lensTimer=0;drawLens();},80);
    }
  }
  function drawLens(){
    if(!$('lensView').open)return;
    const pane=$('lensView'),pins=$('lensPins'),content=[];
    let label=lensCamera||(gpsError?'GPS unavailable':!fresh()?'Waiting for GPS…':fix.accuracy>90?'GPS is too imprecise':
      !heading?'Waiting for compass…':Math.abs(heading.pitch)>52?'Point the camera toward the street':'Look around to find a stop');
    $('lensSelected').hidden=true;
    if(!lensCamera&&fresh()&&heading&&fix.accuracy<=90&&Math.abs(heading.pitch)<=52){
      const bins=[],groups=[];
      for(const item of nearby()){
        const {stop:s,d,direction}=item, relative=angleDiff(direction,heading.direction);
        const paneAspect=pane.clientWidth/Math.max(1,pane.clientHeight);
        const video=$('lensVideo'),videoAspect=video.videoWidth&&video.videoHeight?video.videoWidth/video.videoHeight:paneAspect;
        const hf=Math.tan(32*Math.PI/180)*Math.min(1,paneAspect/videoAspect);
        if(d<Math.max(4,fix.accuracy*.36)||d>320||Math.abs(relative)>=75)continue;
        const h=Math.tan(relative*Math.PI/180)/hf;
        if(Math.abs(h)>.93)continue;
        const found=groups.find(g=>g.stop.name===s.name&&ground(g.stop.xy,s.xy)<65);
        if(found){found.routes.push(...s.routes);continue;}
        groups.push({...item,routes:[...s.routes],h});
      }
      for(const {stop:s,d,routes,h} of groups){
        const x=50+45*h;
        const vertical=(heading.pitch+Math.atan2(1.5,d)*180/Math.PI)*Math.PI/180;
        const y=Math.max(21,Math.min(74,50+50*Math.tan(vertical)/.93));
        if(bins.some(([u,v])=>Math.abs(x-u)*pane.clientWidth<5400&&Math.abs(y-v)*pane.clientHeight<4500)||content.length>=5)continue;
        bins.push([x,y]);
        const ids=[...new Set(routes)],b=el('button','lens-marker');b.type='button';b.style.left=x+'%';b.style.top=y+'%';
        b.setAttribute('aria-label',displayStopName(s.name)+' · '+metres(d));b.setAttribute('aria-pressed',String(lensStop===s.id));
        const dot=el('span','lens-dot');dot.style.background=ids.length?api.color(ids[0]):'#fff';
        b.append(dot,el('span','lens-marker-distance',metres(d)));
        b.onclick=()=>{lensStop=lensStop===s.id?null:s.id;drawLens();};content.push(b);
      }
      const selected=groups.find(g=>g.stop.id===lensStop), detail=$('lensSelected');detail.hidden=!selected;
      if(selected){
        const codes=el('div','lens-route-codes');
        for(const id of new Set(selected.routes)){
          const r=api.route(id);if(!r)continue;const label=el('span','',r.code);label.style.setProperty('--line-color',api.color(id));codes.append(label);
        }
        const link=btn('Show on map',()=>stopInMap(selected.stop.id));
        detail.replaceChildren(el('strong','',displayStopName(selected.stop.name)+' · '+metres(selected.d)),codes,link);
      }
      if(content.length)label=content.length+' '+(content.length===1?'stop':'stops')+' in view';
      else if(!nearby().some(x=>x.d<=320))label='No loaded stops nearby';
    }
    pins.replaceChildren(...content);
    if($('lensStatus').textContent!==label)$('lensStatus').textContent=label;
    $('lensDetail').textContent=gpsError||(!heading&&stream?'A device with an absolute compass is needed for camera pins.':'Approximate GTFS positions'+(fresh()?' · GPS ±'+metres(fix.accuracy):''));
  }
  function layerView(){
    const layers=api.layers(),out=[el('h3','','Map layers')];
    const action=btn('Add GTFS ZIP',()=>$('fileInput').click(),{primary:true,icon:'upload',css:'wide',disabled:api.importing()});
    out.push(row(action,btn('Open base feed',()=>$('baseInput').click(),{disabled:api.importing()})));
    const list=el('div','field-list');
    for(const l of layers){
      const enabled=l.enabled!==false,active=layers.filter(q=>q.enabled!==false).length;
      const actions=[btn(enabled?'On':'Off',()=>api.toggleLayer(l.id).then(render).catch(e=>info(e.message,true)),{
        pressed:enabled,css:'field-action',disabled:enabled&&active===1})];
      if(l.draftId){
        actions.push(btn('Edit',()=>{open('record');const item=drafts.find(x=>x.id===l.draftId);if(item)selectDraft(item);},{css:'field-action',disabled:!!rec}));
      }
      if(l.id!=='base'&&!l.draftId)actions.push(btn('Remove',async()=>{
        try{
          await api.removeLayer(l.id);render();
          const msg=$('fieldMessage');clearTimeout(msgTimer);msg.hidden=false;msg.dataset.tone='info';
          msg.replaceChildren(el('span','','Layer removed. '),btn('Undo',async()=>{
            try{await api.restoreLayer(l);render();info('Layer restored.');}catch(e){info(e.message,true);}
          }));
        }catch(e){info(e.message,true);}
      },{css:'field-action',disabled:enabled&&active===1}));
      list.append(line(l.label,l.feed.counts.routes+' routes · '+l.feed.counts.stops.toLocaleString('en-GB')+' stops',
        l.draftId?'Draft':l.id==='base'?'Base':'GTFS',...actions));
    }
    if(layers.length)out.push(list);
    else out.push(card('layers','No feeds loaded','Add a GTFS ZIP to see routes and stops here.'));
    if(api.importing())out.push(el('div','field-meta','Reading GTFS…'));
    out.push(el('small','','Layers share the same map. Stop IDs and transfers stay tied to their own feed.'));
    out.push(row(btn('Load demo',()=>api.loadDemo().catch(e=>info(e.message,true)),{disabled:api.importing()}),
      btn('Stop names',()=>{api.toggleLabels();render();},{pressed:api.labels()}),
      btn(api.dark()?'Light theme':'Dark theme',()=>{api.setTheme(!api.dark());render();}),
      btn('About',api.about)));
    const exportBox=$('exportMenu');exportBox.classList.add('settings-export');
    out.push(el('hr','field-separator'),$('mapStyleControls'),exportBox);
    updateSettings();
    return out;
  }

  function overlay(){
    if(drawQueued)return;drawQueued=true;requestAnimationFrame(()=>{
      drawQueued=false;
      const all=$('fieldOverlay'),active=tool==='record'||rec?draft:null;
      all.hidden=api.mode()!=='geo'||!fix&&!active;
      if(all.hidden)return;
      const asScreen=points=>points.map(api.project).filter(p=>p?.every(Number.isFinite));
      const q=fix&&api.project(fix.xy),position=$('fieldPosition');position.hidden=!q;
      if(q){
        position.setAttribute('transform','translate('+q[0]+' '+q[1]+')');
        const scale=api.scale();
        $('fieldRadius').setAttribute('r',Math.max(10,Math.min(550,Number(fix.accuracy)/(scale||1))));
        position.style.opacity=fresh()?'1':'.45';
      }
      const trace=active?(rec?(rec.preview??=cleanTrace(active.points,7)):active.points.map(p=>p.xy)):[];
      const sample=Math.max(1,Math.ceil(trace.length/2800)),points=asScreen(trace.filter((p,i)=>i%sample===0||i===trace.length-1));
      const coords=points.map(p=>p.map(v=>v.toFixed(1)).join(',')).join(' ');
      all.style.setProperty('--field-route','#'+(active?.color||'cf5a3d'));
      for(const k of ['fieldTraceHalo','fieldTrace'])$(k).setAttribute('points',coords);
      const group=$('fieldPins'),pins=[];
      if(active&&edit&&['select-vertex','move-vertex','path'].includes(edit.type)){
        for(const [i,p] of active.points.entries())if(i%sample===0){
          const q=api.project(p.xy);if(q)pins.push(svg('circle',{class:'vertex',cx:q[0],cy:q[1],r:edit.n===i?6:3}));
        }
      }
      if(active){
        const ordered=placeDraftStops(active,pathMeasure(trace),true);
        for(const [i,s] of ordered.entries()){
          const q=api.project(s.xy);if(!q)continue;
          pins.push(svg('circle',{cx:q[0],cy:q[1],r:9,class:edit?.n===s.id?'editing':s.suggested?'possible':''}));
          const t=svg('text',{x:q[0],y:q[1]+.3});t.textContent=s.suggested?'?':String(i+1);pins.push(t);
        }
      }
      group.replaceChildren(...pins);
    });
  }
  function refresh(){
    matcher=null;model=null;nearCache=null;lastRenderKey='';
    if(lock&&!api.route(lock.route))lock=null;
    if(tracked&&fresh())updateRide();
    if(tool!=='map'&&!$('fieldBody').contains(document.activeElement))render();
    overlay();
  }
  $('fieldDock').addEventListener('click',e=>{
    const b=e.target.closest('button[data-field]');if(b)open(b.dataset.field===tool?'map':b.dataset.field);
  });
  const grip=$('fieldGrip'),sheet=$('fieldSheet');
  let drag=null,swiped=false;
  grip.onpointerdown=e=>{
    if(e.button!==0)return;
    swiped=false;drag={id:e.pointerId,y:e.clientY};grip.setPointerCapture(e.pointerId);
  };
  grip.onpointermove=e=>{
    if(drag?.id!==e.pointerId)return;
    const dy=e.clientY-drag.y;if(Math.abs(dy)>8)swiped=true;
    if(swiped)sheet.style.setProperty('--sheet-drag',Math.max(-75,Math.min(110,dy))+'px');
  };
  function endGrip(e,apply){
    if(drag?.id!==e.pointerId)return;
    const dy=e.clientY-drag.y;drag=null;sheet.style.removeProperty('--sheet-drag');
    if(!apply||Math.abs(dy)<28)return;
    if(dy<0){
      if(edit){edit=null;tip();render();overlay();}
      setLevel(Math.min(2,sheetLevel+1));
    }else if(sheetLevel===0||dy>145)open('map');
    else setLevel(sheetLevel-1);
  }
  grip.onpointerup=e=>endGrip(e,true);
  grip.onpointercancel=e=>endGrip(e,false);
  grip.onclick=e=>{
    if(e.detail&&swiped)return;
    if(folded&&edit){edit=null;tip();render();overlay();}
    setLevel(folded?1:0);
  };
  $('fieldLocate').onclick=locate;
  $('captureMark').onclick=markHere;$('captureFinish').onclick=finishRecord;
  $('lensClose').onclick=()=>{closeLens();setPurpose('lens',false);render();};
  $('lensBack').onclick=()=>{closeLens();render();};
  $('lensView').addEventListener('cancel',e=>{e.preventDefault();closeLens();setPurpose('lens',false);render();});
  $('draftInput').onchange=async e=>{
    const f=e.target.files[0];e.target.value='';if(!f)return;
    try{
      if(f.size>12*1024*1024)throw Error('Choose an editable draft under 12 MiB.');
      const data=JSON.parse(await f.text());
      if(data.format!=='arteri-route'||data.version!==1||!isDraft(data.draft))throw Error('Choose an Arteri editable draft.');
      const d={...data.draft,id:crypto.randomUUID(),savedAt:null};drafts.push(d);selectDraft(d);info('Draft opened. Save to map when it’s ready.');
    }catch(e){info(e.message,true);}
  };
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){
      if($('lensView').open){closeLens();setPurpose('lens',false);render();}
      if(rec)void snapshot(true);
    }else if(rec){void screenStayOn();captureUI();}
  });
  window.addEventListener('pagehide',()=>{
    closeLens();
    if(watch!=null){geo?.clearWatch(watch);watch=null;}
    if(saveTimer)void snapshot(true);
  });
  window.addEventListener('pageshow',e=>{if(e.persisted&&purposes.size)setPurpose(purposes.values().next().value,true);});
  void restoreLocal('drafts').then(saved=>{
    if(saved?.version===1&&Array.isArray(saved.drafts)){
      drafts=saved.drafts.filter(isDraft);draft=drafts.find(d=>d.id===saved.selected)||drafts.at(-1)||null;
    }
  }).catch(e=>{storageError=e.message;}).finally(()=>{loaded=true;if(tool==='record')render();});
  return {open,tap,overlay,refresh,updateSettings,toggleSettings:()=>open(tool==='layers'?'map':'layers'),error: text=>info(text,true),startRide,close:()=>open('map'),active:()=>tool!=='map'};
}
