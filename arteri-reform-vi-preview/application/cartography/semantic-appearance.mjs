// Source route colors remain unchanged. Where identically colored routes
// share a drawable corridor, assign distinct presentation variants.
export function distinguishSharedColors(routes,edges){
  const byId=new Map(routes.map(r=>[r.id,r])),neighbors=new Map(routes.map(r=>[r.id,new Set()]));
  // Modify hue and lightness around the source color rather than replacing
  // operator identities with an unrelated palette. Original colors remain
  // available to the feed model and the data export.
  function variant(hex,index){
    const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255);
    if(rgb.some(v=>!Number.isFinite(v)))return hex;
    const max=Math.max(...rgb),min=Math.min(...rgb),l=(max+min)/2,d=max-min;
    let h=d?(max===rgb[0]?(rgb[1]-rgb[2])/d:max===rgb[1]?(rgb[2]-rgb[0])/d+2:(rgb[0]-rgb[1])/d+4)*60:0;
    const saturation=d?d/(1-Math.abs(2*l-1)):0;
    const shifts=[-42,38,-79,74,-112,106,-145,140];
    h=((h+shifts[(index-1)%shifts.length])%360+360)%360;
    const light=Math.max(.28,Math.min(.59,l+(index%2?-.07:.03))),sat=Math.max(.27,Math.min(.78,saturation));
    const c=(1-Math.abs(2*light-1))*sat,x=c*(1-Math.abs((h/60)%2-1)),m=light-c/2;
    const v=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];
    return '#'+v.map(a=>Math.round((a+m)*255).toString(16).padStart(2,'0')).join('');
  }
  for(const edge of edges){
    const members=edge.routes??[];
    for(let i=0;i<members.length;i++)for(let j=0;j<i;j++){
      const a=members[i],b=members[j],x=byId.get(a),y=byId.get(b);
      if(!x||!y||x.diagramColor!==y.diagramColor)continue;
      neighbors.get(a).add(b);neighbors.get(b).add(a);
    }
  }
  const index=new Map(),out={};
  for(const r of routes.slice().sort((a,b)=>b.rank-a.rank||a.id.localeCompare(b.id))){
    const occupied=new Set([...neighbors.get(r.id)].map(id=>index.get(id)).filter(n=>n!=null));
    let i=0;while(occupied.has(i))i++;
    index.set(r.id,i);if(i)out[r.id]=variant(r.diagramColor,i);
  }
  return out;
}
