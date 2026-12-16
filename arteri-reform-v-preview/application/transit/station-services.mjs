// A route can serve one platform in one pattern and pass it in another.
// Keep access permissions and pattern identities attached to the source call.
const cache = new WeakMap();

export function passengerAccess(value = '00') {
  const flag = type => type === '0' ? 1 : type === '2' ? 2 : type === '3' ? 4 : 0;
  return {pickup: flag(value[0]), dropoff: flag(value[1])};
}

export function servicesAtStops(feed) {
  if (cache.has(feed)) return cache.get(feed);
  const index = new Map();
  for (const pattern of feed.patterns) for (const [i, id] of pattern.stops.entries()) {
    const access = passengerAccess(pattern.access?.[i]);
    if (!access.pickup && !access.dropoff) continue;
    if (!index.has(id)) index.set(id, new Map());
    const routes = index.get(id);
    if (!routes.has(pattern.route)) routes.set(pattern.route, {pickup: 0, dropoff: 0, calls: []});
    const route = routes.get(pattern.route);
    route.pickup |= access.pickup;
    route.dropoff |= access.dropoff;
    route.calls.push({id, pattern: pattern.key, sequence: i, ...access});
  }
  cache.set(feed, index);
  return index;
}

export function stationServices(index, stopIds) {
  const services = new Map();
  for (const id of stopIds) for (const [route, access] of index.get(id) ?? []) {
    if (!services.has(route)) services.set(route, {id: route, pickup: 0, dropoff: 0, calls: []});
    const entry = services.get(route);
    entry.pickup |= access.pickup;
    entry.dropoff |= access.dropoff;
    entry.calls.push(...access.calls);
  }
  return [...services.values()];
}

export function accessLabel({pickup, dropoff}) {
  const labels = [];
  if (!pickup) labels.push('Alighting only');
  else if (!dropoff) labels.push('Boarding only');
  if (pickup && !(pickup & 1)) labels.push('Boarding by request');
  if (dropoff && !(dropoff & 1)) labels.push('Alighting by request');
  return labels.join(' · ');
}
