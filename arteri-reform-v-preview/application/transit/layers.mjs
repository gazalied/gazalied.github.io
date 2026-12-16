const cache=new WeakMap();
// Preserve raw IDs in the primary feed for backwards compatibility. Each
// other feed has its own ID space, including parent stations and trips.
export function combineNetworks(layers){
  let active=layers.filter(l=>l.enabled!==false&&l.feed);
  if(!active.length)return null;
  if(active.length===1&&active[0].id==='base')return active[0].feed;
  const primary=active.find(l=>l.id==='base'),held=new Set();
  for(const l of layers)for(const field of ['routes','stops','groups','patterns','geometry','facilities','trips','pathways'])for(const row of l.feed?.[field]||[]){
    if(row.id)held.add(row.id);if(row.key)held.add(row.key);
  }
  const merged={name:active.length>1?'Layered network':active[0].feed.name,file:active.length+' active '+(active.length===1?'layer':'layers'),
    routes:[],stops:[],groups:[],patterns:[],geometry:[],trips:[],facilities:[],pathways:[],warnings:[],hasFallback:false,counts:{trips:0}};
  for(const lyr of active){
    const {id,feed}=lyr;
    let prefix='layer:'+id+'/';
    while([...held].some(k=>k.startsWith(prefix)))prefix='@'+prefix;
    const tagged=(v)=>!v?v:lyr===primary?v:prefix+String(v);
    const label=lyr.label||feed.name;
    const model=taggedModel(lyr,tagged,prefix,label);
    for(const [i,r] of model.routes.entries())merged.routes.push({...r,rank:merged.routes.length,sourceLabel:r.sourceLabel||label});
    merged.stops.push(...model.stops);merged.groups.push(...model.groups);merged.patterns.push(...model.patterns);merged.geometry.push(...model.geometry);
    merged.trips.push(...model.trips);merged.facilities.push(...model.facilities);merged.pathways.push(...model.pathways);
    for(const warning of feed.warnings||[])if(!merged.warnings.includes(warning))merged.warnings.push(warning);
    merged.hasFallback||=feed.hasFallback;
    merged.counts.trips+=feed.counts.trips||0;
  }
  for(const field of ['routes','stops','patterns'])merged.counts[field]=merged[field].length;
  return merged;
}
function taggedModel(l,t,prefix,label){
  const f=l.feed;
  let memo=cache.get(f);
  const key=t('test')+'|'+prefix+'|'+label;
  if(memo?.key===key)return memo.model;
  const model={
    routes:f.routes.map(r=>({...r,id:t(r.id),sourceLabel:r.sourceLabel||label})),
    stops:f.stops.map(s=>({...s,id:t(s.id),parent:t(s.parent),routes:s.routes.map(t),transfers:s.transfers.map(t),sourceLabel:s.sourceLabel||label})),
    groups:f.groups.map(g=>({...g,id:t(g.id)})),
    patterns:f.patterns.map(p=>({...p,key:t(p.key),route:t(p.route),stops:p.stops.map(t),shapeKeys:(p.shapeKeys||[]).map(t),tripIds:(p.tripIds||[]).map(t)})),
    trips:(f.trips??[]).map(x=>({...x,id:t(x.id),route:t(x.route),shape:t(x.shape),service:t(x.service)})),
    facilities:(f.facilities??[]).map(s=>({...s,id:t(s.id),parent:t(s.parent)})),
    pathways:(f.pathways??[]).map(x=>({...x,id:t(x.id),from:t(x.from),to:t(x.to)})),
    geometry:f.geometry.map(g=>({...g,key:t(g.key),route:t(g.route),pattern:t(g.pattern)}))
  };
  cache.set(f,{key,model});return model;
}
