let connection;
function db(){
  if(connection)return connection;
  connection=new Promise((resolve,reject)=>{
    if(!globalThis.indexedDB){reject(Error('Device storage is unavailable.'));return;}
    const req=indexedDB.open('arteri-field-project',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('local');
    req.onsuccess=()=>{const d=req.result;d.onversionchange=()=>{d.close();connection=null;};resolve(d);};
    req.onerror=()=>reject(req.error);req.onblocked=()=>reject(Error('Close other Arteri tabs to open device storage.'));
  }).catch(e=>{connection=null;throw e;});
  return connection;
}
async function stored(key,record,write){
  const d=await db();
  return new Promise((resolve,reject)=>{
    const tx=d.transaction('local',write?'readwrite':'readonly'),store=tx.objectStore('local');
    const req=write?store.put(record,key):store.get(key);
    tx.oncomplete=()=>resolve(req.result);
    tx.onerror=tx.onabort=()=>reject(tx.error||req.error||Error('Could not save on this device.'));
  });
}
export const restoreLocal=key=>stored(key,undefined,false);
export const saveLocal=(key,value)=>stored(key,value,true);
