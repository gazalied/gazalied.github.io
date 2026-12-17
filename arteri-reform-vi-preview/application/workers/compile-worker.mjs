import '../vendor/fflate.js';
import {unzipTables,makeNetwork} from '../transit/feed.mjs';
import {compileAtlas} from '../cartography/atlas.mjs';
let model=null,epoch=0;
const turn=()=>new Promise(resolve=>setTimeout(resolve,0));
self.onmessage=async({data})=>{
  if(data.type==='cancel'){epoch++;return;}
  const version=++epoch,id=data.id;
  const send=(type,more={})=>{if(version===epoch)self.postMessage({type,id,...more});};
  try{
    const start=performance.now();
    if(data.type==='import'||data.type==='read'){
      send('progress',{stage:{name:'Read GTFS',percent:2}});
      const feed=makeNetwork(unzipTables(data.buffer,self.fflate),data.file);
      model=feed;
      send('feed',{feed,ms:performance.now()-start});
      if(data.type==='read')return;
      await turn();
    }else if(data.type==='model')model=data.model;
    if(!model)throw Error('Open a GTFS ZIP first.');
    if(version!==epoch)return;
    const then=performance.now(),selection=data.routes||model.routes.map(r=>r.id);
    const progress=stage=>send('progress',{stage});
    const yieldToWorker=async()=>{await turn();if(version!==epoch)throw Error('Cancelled');};
    const preview=layout=>send('preview',{layout});
    const layout=await compileAtlas(model,selection,progress,yieldToWorker,preview,{reform:'reform-vi',design:data.design});
    send('layout',{layout,ms:performance.now()-then});
  }catch(err){send('error',{message:err.message||String(err)});}
};
