// Share a geographic center and ground scale, not the two viewers' zoom numbers.
const DEG=Math.PI/180;
const EARTH=6371008.8;
const MERCATOR_LAT=85.05112878;
const TILE_SIZE=512;
const wrap=degrees=>((degrees+180)%360+360)%360-180;
const lonScale=lat=>EARTH*DEG*Math.max(1e-8,Math.cos(lat*DEG));
const capLat=lat=>Math.max(-MERCATOR_LAT,Math.min(MERCATOR_LAT,lat));
const pair=value=>Array.isArray(value)&&value.length===2&&value.every(Number.isFinite);

export function project(lon,lat,origin){
  let dx=lon-origin[0];if(dx>180)dx-=360;if(dx< -180)dx+=360;
  return [dx*DEG*EARTH*Math.cos(origin[1]*DEG),(origin[1]-lat)*DEG*EARTH];
}

export function validReference(ref){
  return ref&&pair(ref.origin)&&Math.abs(ref.origin[0])<=180&&Math.abs(ref.origin[1])<=90&&pair(ref.offset)&&Number.isFinite(ref.unit)&&ref.unit>0;
}

export function diagramPoint(xy,{origin,offset,unit}){
  const [x,y]=project(...xy,origin);
  return [(x-offset[0])/unit,(y-offset[1])/unit];
}

export function geographicPoint([x,y],{origin,offset,unit}){
  return [wrap(origin[0]+(x*unit+offset[0])/lonScale(origin[1])),Math.max(-90,Math.min(90,origin[1]-(y*unit+offset[1])/(EARTH*DEG)))];
}

export function captureDiagram({center,scale},ref,anchor=null){
  if(!validReference(ref)||!pair(center)||!(scale>0))return null;
  let p=center;
  if(anchor){
    const t=diagramPoint(anchor.xy,ref);
    p=[center[0]-anchor.pos[0]+t[0],center[1]-anchor.pos[1]+t[1]];
  }
  return {center:geographicPoint(p,ref),metersPerPixel:ref.unit/scale};
}

export function placeDiagram(view,ref,anchor=null){
  if(!validReference(ref)||!pair(view?.center)||!Number.isFinite(view.metersPerPixel)||!(view.metersPerPixel>0))return null;
  const p=diagramPoint(view.center,ref),t=anchor&&diagramPoint(anchor.xy,ref);
  const center=t?[p[0]+anchor.pos[0]-t[0],p[1]+anchor.pos[1]-t[1]]:p;
  return {center,scale:ref.unit/view.metersPerPixel};
}

function groundWorld(lat){
  return 2*Math.PI*6378137*Math.cos(capLat(lat)*DEG);
}
export function metersPerPixel(lat,zoom){
  return groundWorld(lat)/(TILE_SIZE*2**zoom);
}
export function mercatorCamera(view){
  const [lon,lat]=view.center;
  return {center:[wrap(lon),capLat(lat)],zoom:Math.log2(groundWorld(lat)/(TILE_SIZE*view.metersPerPixel))};
}

// The station anchor should follow the user only while it is on screen.
export const onScreen=(point,w,h,margin=12)=>point&&point[0]>=margin&&point[1]>=margin&&point[0]<=w-margin&&point[1]<=h-margin;

// Panning and wheel zoom always keep the diagram within reach. A fully
// visible extent is centred on each axis; a closer view allows edge padding.
export function boundDiagramCamera(camera,bounds,width,height,fit){
  if(!bounds?.every(Number.isFinite)||!(width>0&&height>0&&fit>0))return camera;
  const k=Math.max(camera.k,fit);
  const axis=(offset,size,low,high)=>{
    if(k<=fit*1.0001||(high-low)*k<=size-64)return size/2-(low+high)*k/2;
    return Math.max(64-high*k,Math.min(size-64-low*k,offset));
  };
  return {k,x:axis(camera.x,width,bounds[0],bounds[2]),y:axis(camera.y,height,bounds[1],bounds[3])};
}
