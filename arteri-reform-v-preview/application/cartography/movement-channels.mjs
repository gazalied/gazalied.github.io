// Abstract neighboring travel geometry to common drawing channels. A channel
// is a display alignment, and supplies neither a physical link nor a transfer.
export function movementChannels(layout,spacing=2.1){
  const nodes=new Map(),positions=[],channels=[],byEnds=new Map(),sources=[],walks={},terminalNodes=new Map(),terminalSources=new Map();
  const cells=layout.corridors.map(({points})=>raster(points,spacing));
  const sourceNodes=new Map();
  function node([x,y]){
    const key=x+':'+y;
    if(!nodes.has(key)){nodes.set(key,positions.length);positions.push([x*spacing,y*spacing]);}
    return nodes.get(key);
  }
  const alignments=cells.map((line,i)=>{
    const route=layout.corridors[i];
    const path=line.map(node);
    sourceNodes.set(route.a,path[0]);sourceNodes.set(route.b,path.at(-1));
    return path;
  });
  function terminal(source,p,route){
    if(!terminalNodes.has(source)){terminalNodes.set(source,positions.length);positions.push(p);}
    if(!terminalSources.has(route))terminalSources.set(route,new Map());
    const id=terminalNodes.get(source);
    terminalSources.get(route).set(source,id);
    return id;
  }
  function add(from,to,route,source,estimate){
    const a=Math.min(from,to),b=Math.max(from,to),key=a+':'+b+Number(estimate);
    if(!byEnds.has(key)){
      byEnds.set(key,channels.length);channels.push({a,b,points:[positions[a],positions[b]],routes:[],estimate});
      sources.push(new Map());
    }
    const index=byEnds.get(key),road=channels[index],members=sources[index];
    if(!members.has(route)){members.set(route,new Set());road.routes.push(route);}
    members.get(route).add(source);
    return (index+1)*(from===a?1:-1);
  }
  let contractedPatterns=0,stationaryPatterns=0;
  for(const [id,walk] of Object.entries(layout.patternPaths)){
    const route=layout.patternRoutes[id],output=[];
    let short=0;
    for(const arc of walk){
      const index=Math.abs(arc)-1,ordered=alignments[index],edge=layout.corridors[index];
      if(ordered.length===1){short++;continue;}
      const points=arc>0?ordered:ordered.slice().reverse();
      for(let i=1;i<points.length;i++){
        if(points[i-1]!==points[i])output.push(add(points[i-1],points[i],route,index,!!edge.estimate));
      }
    }
    if(short)contractedPatterns++;
    if(walk.length&&!output.length){
      stationaryPatterns++;
      // A whole trip inside one cell still needs drawable service geometry.
      // Preserve its source sequence as a short independent alignment.
      for(const arc of walk){
        const index=Math.abs(arc)-1,{a,b,points,estimate}=layout.corridors[index];
        const from=terminal(a,points[0],route),to=terminal(b,points.at(-1),route);
        const geometry=add(arc>0?from:to,arc>0?to:from,route,index,!!estimate);
        output.push(geometry);
      }
    }
    walks[id]=output;
  }
  return {layout:{corridors:channels,patternPaths:walks,patternRoutes:layout.patternRoutes},sources,sourceNodes,terminalSources,spacing,
    diagnostics:{channels:channels.length,contractedPatterns,stationaryPatterns}};
}

function raster(points,spacing){
  const out=[];
  for(const [i,p] of points.entries()){
    const end=p.map(v=>Math.round(v/spacing));
    if(!i){out.push(end);continue;}
    const start=out.at(-1),dx=end[0]-start[0],dy=end[1]-start[1],count=Math.max(Math.abs(dx),Math.abs(dy));
    for(let j=1;j<=count;j++)out.push([start[0]+Math.round(dx*j/count),start[1]+Math.round(dy*j/count)]);
  }
  return out;
}
