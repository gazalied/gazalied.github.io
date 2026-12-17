export const ENGINE = 'arteri-pre-beta-1';
export const MAX_ZIP = 32 * 1024 * 1024;
const MAX_EXPANDED = 100 * 1024 * 1024;
const PALETTE = ['#ba432b','#156eaa','#157857','#8149a8','#a96609','#b33062','#087980','#535cc0','#557927','#974b3d','#35648b','#a64c85'];
const collator = new Intl.Collator('en',{numeric:true,sensitivity:'base'});
const number = s => s?.trim() ? Number(s) : NaN;
const hex = s => /^#?[0-9a-f]{6}$/i.test(s||'') ? '#'+s.replace('#','').toLowerCase() : '';
export const groupName = s => s.trim().toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export function routeColor(color,dark){
  const c=(hex(color)||PALETTE[0]).slice(1);
  let a=[0,2,4].map(i=>parseInt(c.slice(i,i+2),16));
  const lum=(.2126*a[0]+.7152*a[1]+.0722*a[2])/255;
  const f=dark?Math.max(.1,(.52-lum)/Math.max(.1,1-lum)):Math.min(0,(.55-lum)/Math.max(.1,lum));
  a=a.map(n=>Math.round(f>=0?n+(255-n)*f:n*(1+f)));
  return '#'+a.map(n=>n.toString(16).padStart(2,'0')).join('');
}
export function* csv(text){
  let row=[],value='',quoted=false;
  for(let i=text.charCodeAt(0)===0xfeff?1:0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'){if(text[i+1]==='"'){value+='"';i++;}else quoted=false;}
      else value+=c;
    }else if(c==='"'&&!value)quoted=true;
    else if(c===','){row.push(value);value='';}
    else if(c==='\r'||c==='\n'){
      if(c==='\r'&&text[i+1]==='\n')i++;
      row.push(value);if(row.some(Boolean))yield row;row=[];value='';
    }else value+=c;
  }
  if(quoted)throw Error('A GTFS table contains an unclosed quote.');
  if(value||row.length){row.push(value);yield row;}
}
function scan(data,name,required,fn){
  if(!data[name]){
    if(required)throw Error('Missing '+name+'.txt. Open a GTFS Schedule ZIP.');
    return;
  }
  const rows=csv(data[name]);
  const fields=(rows.next().value||[]).map(f=>f.trim());
  if(required)for(const f of required)if(!fields.includes(f))throw Error(name+'.txt is missing '+f+'.');
  const at=new Map(fields.map((f,i)=>[f,i]));
  for(const row of rows)fn(field=>(row[at.get(field)]||'').trim());
}
function coord(x,y){
  const lon=number(x),lat=number(y);
  return Number.isFinite(lon)&&Number.isFinite(lat)&&Math.abs(lat)<=90&&Math.abs(lon)<=180?[lon,lat]:null;
}
export function unzipTables(buffer,zipper){
  const bytes=new Uint8Array(buffer);
  if(bytes.length>MAX_ZIP)throw Error('Choose a GTFS ZIP under 32 MiB.');
  let expanded=0;const names=new Set(),dec=new TextDecoder(),data={};
  let entries;
  try{
    entries=zipper.unzipSync(bytes,{filter:file=>{
      const match=/(?:^|\/)(agency|routes|stops|trips|stop_times|shapes|transfers|pathways)\.txt$/i.exec(file.name);
      if(!match)return false;
      const n=match[1].toLowerCase();
      if(names.has(n))throw Error('The ZIP contains multiple '+n+'.txt files.');
      names.add(n);expanded+=file.originalSize;
      if(expanded>MAX_EXPANDED)throw Error('Core GTFS tables expand beyond 100 MiB.');
      return true;
    }});
  }catch(err){throw Error('Could not open the ZIP: '+err.message);}
  for(const [p,buf] of Object.entries(entries))data[p.split('/').pop().toLowerCase().replace(/\.txt$/,'')]=dec.decode(buf);
  return data;
}
export function makeNetwork(data,filename=''){
  const stops=new Map(),all=new Map(),trips=new Map(),runStops=new Map(),shapeIds=new Set(),shapes=new Map(),warnings=[];
  const pathways=[],diagnostics={invalidStopCoordinates:0,unresolvedStopCalls:0,invalidTrips:0,invalidStopTimes:0,invalidPathways:0};
  let agency='';
  scan(data,'agency',null,g=>{if(!agency)agency=g('agency_name');});
  scan(data,'routes',['route_id'],g=>{
    const id=g('route_id');if(!id)return;
    if(all.has(id))throw Error('Repeated route ID: '+id);
    const short=g('route_short_name');
    all.set(id,{id,short,name:g('route_long_name')||short||id,sourceColor:hex(g('route_color')),type:g('route_type'),service:g('route_desc')});
  });
  const count=(m,k)=>m.set(k,(m.get(k)||0)+1);
  const shortCount=new Map();
  for(const r of all.values())count(shortCount,r.short);
  const routes=[...all.values()].sort((a,b)=>collator.compare(a.short||a.id,b.short||b.id)||collator.compare(a.id,b.id));
  for(const [i,r] of routes.entries()){
    r.rank=i;const code=r.id;
    r.code=r.short&&shortCount.get(r.short)===1?r.short:(code.length<=15?code:String(i+1));
    r.color=r.sourceColor||PALETTE[i%PALETTE.length];
    r.diagramColor=r.color;
  }
  scan(data,'stops',['stop_id','stop_lat','stop_lon'],g=>{
    const id=g('stop_id');if(!id)return;
    if(stops.has(id))throw Error('Repeated stop ID: '+id);
    const xy=coord(g('stop_lon'),g('stop_lat')),type=g('location_type');
    if(!xy&&(!type||type==='0'||type==='1'))diagnostics.invalidStopCoordinates++;
    stops.set(id,{id,name:g('stop_name')||id,xy,parent:g('parent_station'),desc:g('stop_desc'),type,platform:g('platform_code'),routes:[],transfers:[]});
  });
  scan(data,'trips',['trip_id','route_id'],g=>{
    const id=g('trip_id'),route=g('route_id');if(!id||!all.has(route)){diagnostics.invalidTrips++;return;}
    if(trips.has(id))throw Error('Repeated trip ID: '+id);
    const shape=g('shape_id');if(shape)shapeIds.add(shape);
    trips.set(id,{id,route,shape,head:g('trip_headsign'),direction:g('direction_id'),service:g('service_id')});
  });
  scan(data,'stop_times',['trip_id','stop_id','stop_sequence'],g=>{
    const trip=g('trip_id'),seq=number(g('stop_sequence'));
    if(!trips.has(trip)||!Number.isInteger(seq)||seq<0){diagnostics.invalidStopTimes++;return;}
    if(!runStops.has(trip))runStops.set(trip,[]);
    runStops.get(trip).push([seq,g('stop_id'),(g('pickup_type')||'0')+(g('drop_off_type')||'0')]);
  });
  scan(data,'shapes',null,g=>{
    const id=g('shape_id');if(!shapeIds.has(id))return;
    const xy=coord(g('shape_pt_lon'),g('shape_pt_lat')),seq=number(g('shape_pt_sequence'));
    if(!xy||!Number.isFinite(seq))return;
    if(!shapes.has(id))shapes.set(id,[]);
    shapes.get(id).push([seq,xy]);
  });
  const variants=new Map(),geometry=[],shapeUsed=new Set(),routeUsed=new Set();
  for(const trip of trips.values()){
    const rows=runStops.get(trip.id)||[],source=(shapes.get(trip.shape)?.length||0)>1;
    const shapeKey=source?JSON.stringify([trip.route,trip.shape]):null;
    const chunks=[[]];rows.sort((a,b)=>a[0]-b[0]);
    // A missing stop breaks a sequence rather than creating a false direct edge.
    for(const [,id,access] of rows){
      const stop=stops.get(id),last=chunks.at(-1);
      if(!stop?.xy){diagnostics.unresolvedStopCalls++;if(last.length)chunks.push([]);continue;}
      last.push([id,access]);
    }
    for(const chunk of chunks)if(chunk.length){
      const ids=chunk.map(row=>row[0]),access=chunk.map(row=>row[1]);
      routeUsed.add(trip.route);
      for(const id of ids){const r=stops.get(id).routes;if(!r.includes(trip.route))r.push(trip.route);}
      const key=JSON.stringify([trip.route,chunk]);
      if(variants.has(key)){
        const v=variants.get(key);v.trips++;v.tripIds.push(trip.id);v.source||=source;
        if(shapeKey&&!v.shapeKeys.includes(shapeKey))v.shapeKeys.push(shapeKey);
        if(trip.direction&&!v.directions.includes(trip.direction))v.directions.push(trip.direction);
      }else variants.set(key,{key,route:trip.route,stops:ids,access,head:trip.head,trips:1,tripIds:[trip.id],source,
        shapeKeys:shapeKey?[shapeKey]:[],directions:trip.direction?[trip.direction]:[]});
    }
    if(source){
      const k=JSON.stringify([trip.route,trip.shape]);if(shapeUsed.has(k))continue;
      shapeUsed.add(k);
      const pts=shapes.get(trip.shape);pts.sort((a,b)=>a[0]-b[0]);
      geometry.push({route:trip.route,key:shapeKey,coords:pts.map(a=>a[1]),source:true});
    }
  }
  let hasFallback=false;
  for(const p of variants.values())if(p.stops.length>1&&!p.source){geometry.push({route:p.route,pattern:p.key,coords:p.stops.map(id=>stops.get(id).xy),source:false});hasFallback=true;}
  if(!geometry.length)throw Error('No usable route geometry. Check the stop coordinates and stop_times.txt.');
  if(diagnostics.invalidStopCoordinates||diagnostics.unresolvedStopCalls)warnings.push('Unresolved stop coordinates or references split affected trip sequences.');
  if(diagnostics.invalidTrips||diagnostics.invalidStopTimes)warnings.push('Some trips or stop times had invalid IDs, references or sequences.');
  if(routeUsed.size<routes.length)warnings.push((routes.length-routeUsed.size)+' route(s) have no usable stops.');
  if(hasFallback)warnings.push('Routes without shapes are drawn between stops.');
  scan(data,'transfers',null,g=>{
    const a=stops.get(g('from_stop_id')),b=stops.get(g('to_stop_id'));
    if(!a||!b||a===b||!a.routes.length||!b.routes.length)return;
    // Route-specific rules aren't generic walk links.
    if(g('from_route_id')||g('to_route_id')||g('from_trip_id')||g('to_trip_id'))return;
    if(['','0','1','2'].includes(g('transfer_type'))&&!a.transfers.includes(b.id))a.transfers.push(b.id);
  });
  scan(data,'pathways',null,g=>{
    const id=g('pathway_id'),from=g('from_stop_id'),to=g('to_stop_id'),mode=g('pathway_mode'),direction=g('is_bidirectional');
    if(!id||!stops.has(from)||!stops.has(to)||!['1','2','3','4','5','6','7'].includes(mode)||!['0','1'].includes(direction)){
      diagnostics.invalidPathways++;return;
    }
    pathways.push({id,from,to,mode,bidirectional:direction==='1'});
  });
  const served=[...stops.values()].filter(s=>s.xy&&s.routes.length);
  return { name:agency||filename.replace(/\.zip$/i,'').replace(/[_-]+/g,' ')||'Transit network',
    file:filename,routes,stops:served,groups:[...stops.values()].filter(s=>s.type==='1').map(({id,name,xy})=>({id,name,xy})),
    facilities:[...stops.values()].filter(s=>['2','3','4'].includes(s.type)),
    trips:[...trips.values()],pathways,diagnostics,
    patterns:[...variants.values()].sort((a,b)=>all.get(a.route).rank-all.get(b.route).rank||b.trips-a.trips||a.key.localeCompare(b.key)),
    geometry,hasFallback,warnings,counts:{routes:all.size,stops:served.length,patterns:variants.size,trips:trips.size},
  };
}
