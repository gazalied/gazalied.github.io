import {armPairKey} from './corridor-slots.mjs';

// Swap complete runs of two services together. A cheap win at a branch
// must not introduce a lane inversion at the next junction.
export function orderJunctionLanes(rows,nodes,pairs,movements){
  const junctions=new Map();
  for(const [node,arms] of nodes){
    if(arms.length<2)continue;
    const ordered=[...arms].sort((a,b)=>Math.atan2(a.out[1],a.out[0])-Math.atan2(b.out[1],b.out[0])||a.key-b.key);
    const links=[];
    for(const [i,a] of ordered.entries())for(const [j,b] of ordered.entries()){
      if(j<=i)continue;
      for(const route of movements.get(armPairKey(a.key,b.key))||[]){
        if(rows[a.i].fixed.has(route)&&rows[b.i].fixed.has(route))links.push({a,b,i,j,route});
      }
    }
    if(links.length>1)junctions.set(node,links);
  }
  const endpoint=(arm,rank,route)=>rank*10000+(arm.end?-1:1)*rows[arm.i].fixed.get(route);
  function count(node){
    const segments=(junctions.get(node)||[]).map(({a,b,i,j,route})=>
      [endpoint(a,i,route),endpoint(b,j,route),route]);
    let crossings=0;
    for(const [j,[c,d,s]] of segments.entries())for(let i=0;i<j;i++){
      const [a,b,r]=segments[i];
      if(r!==s&&(a<c&&c<b&&b<d||c<a&&a<d&&d<b))crossings++;
    }
    return crossings;
  }
  const costs=new Map([...junctions.keys()].map(node=>[node,count(node)]));
  const before=[...costs.values()].reduce((a,b)=>a+b,0);
  for(let pass=0;pass<2;pass++){
    const checked=new Set();
    let improved=false;
    for(const [i,row] of rows.entries()){
      if(!row.n.some(node=>costs.get(node)))continue;
      const groups=row.groups.filter(ids=>ids.length===1&&row.fixed.has(ids[0]));
      for(const [j,[a]] of groups.entries())for(let k=0;k<j;k++){
        const [b]=groups[k],signature=JSON.stringify([a,b].sort()),run=new Set([i]),queue=[i];
        let valid=true;
        for(const edge of queue)for(const end of [0,1]){
          const next=pairs.get(edge*2+end);
          if(!next||run.has(next.i))continue;
          const other=rows[next.i];
          if(!(other.fixed.has(a)&&other.fixed.has(b)))continue;
          if(![a,b].every(id=>other.groups[other.slots.get(id)]?.length===1)){valid=false;continue;}
          run.add(next.i);queue.push(next.i);
        }
        const key=signature+':'+Math.min(...run);
        if(!valid||checked.has(key))continue;
        checked.add(key);
        const affected=new Set(queue.flatMap(i=>rows[i].n).filter(n=>junctions.has(n)));
        const swap=()=>{
          for(const i of queue){
            const fixed=rows[i].fixed,x=fixed.get(a),y=fixed.get(b);
            fixed.set(a,y);fixed.set(b,x);
          }
        };
        const past=[...affected].reduce((sum,node)=>sum+costs.get(node),0);
        swap();
        const next=[...affected].map(node=>[node,count(node)]);
        if(next.reduce((sum,[,value])=>sum+value,0)<past){
          for(const [node,value] of next)costs.set(node,value);
          improved=true;
        }else swap();
      }
    }
    if(!improved)break;
  }
  return {before,after:[...costs.values()].reduce((a,b)=>a+b,0)};
}
