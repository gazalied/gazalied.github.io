import {segmentContact} from './junction-connectors.mjs';

export function connectedBoardingLanes(markers,gap,lookup){
  if(markers.length<2)return [];
  const links=[];
  for(const [i,a] of markers.entries())for(const b of markers.slice(0,i)){
    if(!a.route||!b.route||a.route===b.route)continue;
    const dx=b.p[0]-a.p[0],dy=b.p[1]-a.p[1],d=Math.hypot(dx,dy);
    if(d<gap*.58||d>gap*1.36)continue;
    const box=[Math.min(a.p[0],b.p[0])-1,Math.min(a.p[1],b.p[1])-1,
      Math.max(a.p[0],b.p[0])+1,Math.max(a.p[1],b.p[1])+1];
    const nearby=[...lookup(box)];
    if(nearby.some(s=>!s.line.routes.some(r=>r===a.route||r===b.route)&&
      (segmentContact(a.p,b.p,s.a,s.b)?.distance??Infinity)<.6))continue;
    const tangent=nearby.find(s=>s.line.routes.includes(a.route)&&
      (segmentContact(a.p,b.p,s.a,s.b)?.distance??Infinity)<.4);
    if(!tangent)continue;
    const vx=tangent.b[0]-tangent.a[0],vy=tangent.b[1]-tangent.a[1];
    if(Math.abs(dx*vx+dy*vy)/(d*Math.hypot(vx,vy))>.34)continue;
    links.push({points:[a.p,b.p],id:a.node.id,ids:[a.node.id],caption:a.node.name,
      routes:[a.route,b.route],kind:'served-lanes'});
  }
  return links;
}
