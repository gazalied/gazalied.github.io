// Final-ink routing on fixed corridor ports. All coordinates are CSS pixels.
const separation = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const vector = (a, b) => [b[0] - a[0], b[1] - a[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

export function connectorCurve(movement, gap, scales = [1, 1]) {
  const {from, to, inward, outward} = movement;
  const a = vector(inward, from), b = vector(to, outward);
  const da = separation(inward, from), db = separation(to, outward), span = separation(from, to);
  if (!gap || span < 2 || !da || !db) return [from, to];
  const reach = Math.min(gap * 2, span * .42, da * .68, db * .68);
  const p = from.map((v, i) => v + a[i] * reach * scales[0] / da);
  const q = to.map((v, i) => v - b[i] * reach * scales[1] / db);
  const points = [from];
  for (let j = 1; j < 8; j++) {
    const t = j / 8, u = 1 - t;
    points.push(from.map((v, i) => u ** 3 * v + 3 * u * u * t * p[i] + 3 * u * t * t * q[i] + t ** 3 * to[i]));
  }
  points.push(to);
  return points;
}

function distanceSquared(point, a, b) {
  const dx=b[0]-a[0],dy=b[1]-a[1],x=point[0]-a[0],y=point[1]-a[1];
  const t=Math.max(0,Math.min(1,(dx*x+dy*y)/(dx*dx+dy*dy||1)));
  return (x-dx*t)**2+(y-dy*t)**2;
}

export function segmentContact(a, b, c, d) {
  const ux=b[0]-a[0],uy=b[1]-a[1],vx=d[0]-c[0],vy=d[1]-c[1];
  const len=Math.sqrt(ux*ux+uy*uy),other=Math.sqrt(vx*vx+vy*vy);
  if (!len || !other) return null;
  const det=ux*vy-uy*vx,sine=Math.abs(det)/(len*other);
  let crossing=null;
  if(sine>1e-6){
    const x=c[0]-a[0],y=c[1]-a[1],t=(x*vy-y*vx)/det,s=(x*uy-y*ux)/det;
    if(t>=0&&t<=1&&s>=0&&s<=1)crossing=[a[0]+t*ux,a[1]+t*uy];
  }
  const distance=crossing?0:Math.sqrt(Math.min(distanceSquared(a,c,d),distanceSquared(b,c,d),distanceSquared(c,a,b),distanceSquared(d,a,b)));
  return {sine,distance,crossing,len,other};
}

export function segments(points, radius) {
  const items = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (separation(a, b) <= .01) continue;
    items.push({a, b, radius, box: [
      Math.min(a[0], b[0]) - radius, Math.min(a[1], b[1]) - radius,
      Math.max(a[0], b[0]) + radius, Math.max(a[1], b[1]) + radius,
    ]});
  }
  return items;
}

export function occupiedInk(lines, separator, width, height) {
  const cell = 32, bins = new Map();
  function visit([left, top, right, bottom], fn) {
    for (let x = Math.floor(Math.max(left, -cell * 3) / cell); x <= Math.floor(Math.min(right, width + cell * 3) / cell); x++) {
      for (let y = Math.floor(Math.max(top, -cell * 3) / cell); y <= Math.floor(Math.min(bottom, height + cell * 3) / cell); y++) fn(x + ':' + y);
    }
  }
  for (const line of lines) {
    if (line.alpha < .5) continue;
    const radius = (line.width + (line.casing === false ? 0 : separator)) / 2;
    for (const segment of segments(line.points, radius)) {
      const item = {...segment, line};
      visit(segment.box, key => {
        if (!bins.has(key)) bins.set(key, []);
        bins.get(key).push(item);
      });
    }
  }
  return box => {
    const items = new Set();
    visit(box, key => bins.get(key)?.forEach(item => items.add(item)));
    return items;
  };
}

function intersects(a, b) {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

function movementCost(points, radius, occupied) {
  const legs = segments(points, radius);
  let cost = 0;
  for (const part of legs) {
    for (const other of occupied) {
      if (!intersects(part.box, other.box)) continue;
      const contact = segmentContact(part.a, part.b, other.a, other.b);
      if (!contact) continue;
      const clearance = radius + other.radius;
      if (contact.distance >= clearance) continue;
      // Transverse crossings can be legible. Long, shallow ink contacts are
      // harder to trace. Include the painted casing in the clearance.
      const overlap = 1 - contact.distance / clearance;
      cost += overlap * Math.min(contact.len, contact.other, clearance) * (1 + 2 * (1 - contact.sine));
      if (contact.crossing) cost += 2 + 5 * (1 - contact.sine);
    }
  }
  for (let i = 0; i < legs.length; i++) {
    for (let j = i + 2; j < legs.length; j++) {
      const a = legs[i], b = legs[j];
      if (intersects(a.box, b.box) && segmentContact(a.a, a.b, b.a, b.b)?.crossing) return Infinity;
    }
  }
  return cost;
}

const alternatives = [[.65, .65], [.65, 1.3], [1.3, .65], [1.35, 1.35], [1.7, .9], [.9, 1.7]];

export function coordinateConnectors(movements, lines, {gap, separator, width, height, independent = false, choices = null}) {
  const records = movements.map(movement => {
    const original = connectorCurve(movement, gap);
    const saved=choices?.get(movement.identity);
    const points=saved?connectorCurve(movement,gap,saved):original;
    const radius = (movement.style.width + (movement.style.casing === false ? 0 : separator)) / 2;
    const lead = vector(movement.inward, movement.from), trail = vector(movement.to, movement.outward);
    const chord = vector(movement.from, movement.to);
    const straight = [lead, trail].every(v => dot(v, chord) >= .985 * Math.hypot(...v) * Math.hypot(...chord));
    return {movement, points, original, cached:saved!==undefined, radius, straight, legs: segments(points, radius).map(s => ({...s, owner: movement}))};
  });
  if (independent || !records.some(record=>!record.cached&&!record.straight&&record.points.length>=3)) return records;
  const fixed = occupiedInk(lines, separator, width, height);
  const cell = Math.max(20, gap * 4), bins = new Map();
  const around = (record, action) => {
    const {from, to} = record.movement, pad = gap * 4;
    for (let x = Math.floor((Math.min(from[0], to[0]) - pad) / cell); x <= Math.floor((Math.max(from[0], to[0]) + pad) / cell); x++) {
      for (let y = Math.floor((Math.min(from[1], to[1]) - pad) / cell); y <= Math.floor((Math.max(from[1], to[1]) + pad) / cell); y++) action(x + ':' + y);
    }
  };
  for (const record of records) around(record, key => {
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(record);
  });
  // Nearby junctions share the same occupancy index. Movement endpoints,
  // approach tangents and compiled slots stay fixed during the solve.
  for (const record of records) {
    const {movement, radius, straight} = record;
    if (record.cached || straight || record.points.length < 3) continue;
    const nearby = new Set();
    around(record, key => bins.get(key)?.forEach(other => nearby.add(other)));
    nearby.delete(record);
    const {from,to}=movement;
    const pad=gap*1.85+radius;
    const window=[Math.min(from[0],to[0])-pad,Math.min(from[1],to[1])-pad,
      Math.max(from[0],to[0])+pad,Math.max(from[1],to[1])+pad];
    const occupied=[...fixed(window)].filter(s=>intersects(s.box,window)&&!s.line.routes.includes(movement.route));
    for(const other of nearby)if(other.movement.route!==movement.route)
      for(const leg of other.legs)if(intersects(leg.box,window))occupied.push(leg);
    let best = movementCost(record.points, radius, occupied);
    let choice=null;
    if(best>=gap*.8)for (const scale of alternatives) {
      const points = connectorCurve(movement, gap, scale);
      const bias = gap * .28 * (Math.abs(scale[0] - 1) + Math.abs(scale[1] - 1));
      const score = movementCost(points, radius, occupied) + bias;
      if (score + .25 >= best) continue;
      best = score;
      record.points = points; choice=scale;
    }
    // Cache only interior decisions so a clipped neighbour cannot decide
    // the shape permanently as it enters the viewport.
    const margin=gap*7;
    if(window[0]>margin&&window[1]>margin&&window[2]<width-margin&&window[3]<height-margin)
      choices?.set(movement.identity,choice);
    if (record.points !== record.original) record.legs = segments(record.points, radius).map(s => ({...s, owner: movement}));
  }
  return records;
}
