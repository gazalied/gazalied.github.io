import locality from '../assets/styles/locality.json' with {type:'json'};
import network from '../assets/styles/network.json' with {type:'json'};
import contrast from '../assets/styles/contrast.json' with {type:'json'};
import {routeColor} from '../transit/feed.mjs';

const limits=(min,max)=>v=>Number.isFinite(v)&&v>=min&&v<=max;
const oneOf=(...values)=>v=>values.includes(v);
const color=v=>typeof v==='string'&&/^#[\da-f]{6}$/i.test(v);
const record=v=>v&&typeof v==='object'&&!Array.isArray(v);
const rules={
  layout:{angularSystem:oneOf('orthogonal','octilinear','multilinear','flexible'),bendPenalty:limits(.1,12),
    density:limits(.55,1.5),clearance:limits(.02,.65)},
  routes:{width:limits(.04,.24),gap:limits(.025,.16),casing:limits(0,.025+.04),cornerRadius:limits(.09,1.2),
    cap:oneOf('round','butt','square'),join:oneOf('round','bevel','miter'),opacity:limits(.25,1),
    palette:v=>Array.isArray(v)&&v.length<=48&&v.every(color),
    colors:v=>record(v)&&Object.keys(v).length<=1000&&Object.values(v).every(color)},
  stations:{shared:oneOf('connected-dots','capsule','individual'),radius:limits(1.5,6),outline:limits(.5,3),
    fill:color,directional:oneOf('triangle','circle'),transfers:oneOf('source-only')},
  labels:{font:oneOf('PT Sans','system-ui','Arial','Georgia'),size:limits(8,18),halo:limits(0,5),badges:oneOf(true,false)},
  background:{color,night:color,context:oneOf(true,false)},
  crossings:{treatment:oneOf('junction-casing','plain')},
  scale:{network:limits(1,8),locality:limits(2,15),details:limits(8,45)},
  geographic:{displacement:limits(0,24)}
};
export function normalizeDesign(input){
  if(!record(input)||input.schemaVersion!==1||typeof input.name!=='string'||!input.name.trim()||input.name.length>64)
    throw Error('Choose a cartographic style with schemaVersion 1 and a name.');
  for(const key of Object.keys(input))if(!Object.hasOwn(rules,key)&&key!=='schemaVersion'&&key!=='name')throw Error('Unknown style section '+key+'.');
  const style={schemaVersion:1,name:input.name.trim()};
  for(const [section,checks] of Object.entries(rules)){
    const values=Object.hasOwn(input,section)?input[section]:{};
    if(!record(values))throw Error('Invalid style section '+section+'.');
    for(const [key,value] of Object.entries(values))
      if(!Object.hasOwn(checks,key)||!checks[key](value))throw Error('Invalid style property '+section+'.'+key+'.');
    style[section]={...locality[section],...values};
  }
  if(style.scale.locality<=style.scale.network)throw Error('Locality scale must follow network scale.');
  if(style.routes.casing>=style.routes.gap)throw Error('Casing must fit inside the separation between lanes.');
  style.routes.palette=style.routes.palette.slice();
  style.routes.colors=Object.fromEntries(Object.entries(style.routes.colors));
  return style;
}
export const designs=Object.freeze({
  locality:normalizeDesign(locality),network:normalizeDesign(network),contrast:normalizeDesign(contrast)
});
export const defaultDesign=designs.locality;
export function designKey({layout,routes,stations,labels}){
  return JSON.stringify([layout,routes.width,routes.gap,routes.casing,routes.cornerRadius,stations.radius,stations.outline,labels.size,labels.font]);
}
export function movementDimensions(style){
  return {stroke:style.routes.width,casing:style.routes.casing,pitch:style.routes.width+style.routes.gap,
    clearance:style.layout.clearance,cornerRadius:style.routes.cornerRadius,design:style};
}
export function designColor(style,route,id,dark){
  const {colors,palette}=style.routes;
  const override=Object.hasOwn(colors,id)?colors[id]:null;
  const c=override??(palette.length?palette[(route?.rank??0)%palette.length]:route?.diagramColor);
  return routeColor(c,dark);
}
