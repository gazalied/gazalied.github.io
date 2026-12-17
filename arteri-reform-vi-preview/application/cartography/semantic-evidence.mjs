// Adaptive matching substrate. Sparse certified geometry stays unsnapped.
// In congested cells only, coarsen established traversal evidence to
// display alignment candidates. Shared cell nodes never confer boarding
// or a transfer; every movement is rebuilt from a directed pattern walk.
export function semanticEvidence(layout,spacing=2.1){
  const {corridors,patternPaths,patternRoutes}=layout;
  const service=corridors.map(()=>new Set());
  for(const [key,arcs] of Object.entries(patternPaths))for(const a of arcs)service[Math.abs(a)-1].add(patternRoutes[key]);
  const cell=p=>p.map(v=>Math.round(v/spacing)),key=p=>p.join(':');
  const bins=new Map(),rawPositions=new Map();
  for(const [i,r] of corridors.entries()){
    if(!service[i].size)continue;
    rawPositions.set(r.a,r.points[0]);rawPositions.set(r.b,r.points.at(-1));
    for(const p of r.points){
      const c=key(cell(p));if(!bins.has(c))bins.set(c,new Set());
      const b=bins.get(c);for(const s of service[i])b.add(s);
    }
  }
  const dense=new Set();
  for(const [k,b] of bins)if(b.size>=5){
    const [x,y]=k.split(':').map(Number);
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)dense.add(key([x+dx,y+dy]));
  }
  const nodes=new Map(),positions=[],channels=[],sources=[],byKey=new Map(),sourceNodes=new Map(),terminalSources=new Map();
  function node(id,p){if(!nodes.has(id)){nodes.set(id,positions.length);positions.push(p);}return nodes.get(id);}
  const clustered=p=>{const c=cell(p);return node('cell:'+key(c),c.map(v=>v*spacing));};
  for(const [id,p] of rawPositions)sourceNodes.set(id,dense.has(key(cell(p)))?clustered(p):node('source:'+id,p));
  // Build candidate edge sequences once per source edge. Distinct sparse
  // roads connecting identical endpoints retain distinct edge identities.
  const portions=corridors.map((r,i)=>{
    const a=sourceNodes.get(r.a),b=sourceNodes.get(r.b);
    if(a==null||b==null)return [];
    if(dense.has(key(cell(r.points[0])))&&dense.has(key(cell(r.points.at(-1))))&&r.points.every(p=>dense.has(key(cell(p))))){
      const cells=[];
      for(const p of r.points){
        const end=cell(p);
        if(!cells.length){cells.push(end);continue;}
        const start=cells.at(-1),dx=end[0]-start[0],dy=end[1]-start[1],n=Math.max(Math.abs(dx),Math.abs(dy));
        for(let j=1;j<=n;j++)cells.push([start[0]+Math.round(dx*j/n),start[1]+Math.round(dy*j/n)]);
      }
      const path=cells.map(p=>clustered(p.map(v=>v*spacing))),out=[];
      for(let j=1;j<path.length;j++)if(path[j-1]!==path[j])out.push({a:path[j-1],b:path[j],points:[positions[path[j-1]],positions[path[j]]],key:'shared'});
      return out;
    }
    const points=r.points.slice();points[0]=positions[a];points[points.length-1]=positions[b];
    return a===b?[]:[{a,b,points,key:'source:'+i}];
  });
  function add(part,source,route,estimate){
    const a=Math.min(part.a,part.b),b=Math.max(part.a,part.b),id=a+':'+b+':'+part.key+':'+Number(estimate);
    if(!byKey.has(id)){byKey.set(id,channels.length);channels.push({a,b,points:part.a===a?part.points:part.points.slice().reverse(),routes:[],estimate});sources.push(new Map());}
    const i=byKey.get(id),r=channels[i],m=sources[i];
    if(!m.has(route)){m.set(route,new Set());r.routes.push(route);}m.get(route).add(source);
    return (i+1)*(part.a===a?1:-1);
  }
  const walks=Object.create(null);
  let contractedPatterns=0,stationaryPatterns=0;
  for(const [key,arcs] of Object.entries(patternPaths)){
    const route=patternRoutes[key],walk=[];let reduced=false;
    for(const arc of arcs){
      const i=Math.abs(arc)-1,list=portions[i];
      if(!list.length){reduced=true;continue;}
      for(const p of arc>0?list:list.slice().reverse().map(p=>({...p,a:p.b,b:p.a,points:p.points.slice().reverse()})))walk.push(add(p,i,route,!!corridors[i].estimate));
    }
    if(reduced)contractedPatterns++;
    if(arcs.length&&!walk.length){
      stationaryPatterns++;
      // A complete pattern reduced to a cell must still be drawable.
      if(!terminalSources.has(route))terminalSources.set(route,new Map());
      for(const arc of arcs){
        const i=Math.abs(arc)-1,r=corridors[i],a=node('fallback:'+r.a,r.points[0]),b=node('fallback:'+r.b,r.points.at(-1));
        terminalSources.get(route).set(r.a,a);terminalSources.get(route).set(r.b,b);
        if(a!==b)walk.push(add({a:arc>0?a:b,b:arc>0?b:a,points:arc>0?r.points:r.points.slice().reverse(),key:'fallback:'+i},i,route,!!r.estimate));
      }
    }
    walks[key]=walk;
  }
  return {layout:{corridors:channels,patternPaths:walks,patternRoutes},sources,sourceNodes,terminalSources,diagnostics:{channels:channels.length,contractedPatterns,stationaryPatterns,denseEvidenceCells:dense.size,sparseEvidenceEdges:channels.filter(x=>x.points.length>2).length}};
}
