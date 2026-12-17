import {composeGeography} from '../cartography/geographic-composition.mjs';

self.onmessage=({data:{feed,limit}})=>{
  const composed=composeGeography(feed,limit);
  self.postMessage(composed.flatMap((geometry,index)=>geometry.displaced?[[index,geometry.coords]]:[]));
};
