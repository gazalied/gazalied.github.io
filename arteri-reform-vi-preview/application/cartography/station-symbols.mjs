import {designColor} from './design-style.mjs';
import {routeColor} from '../transit/feed.mjs';
import {accessLabel} from '../transit/station-services.mjs';
import {displayStopName} from '../app/display-names.mjs';

const dotRadius = 2.65;
const palette = dark => dark ? {fill: '#e9eff6', outline: '#324256', selected: '#b73f2f', text: '#17253a'} :
  {fill: '#fff', outline: '#26374d', selected: '#b73f2f', text: '#25364d'};
const radians = angle => Math.atan2(Math.sin(angle * 2), Math.cos(angle * 2)) / 2;

export function stationSymbol(station, services, routes, {
  hidden, at, axis = null, minWidth = 0, maxDots = 6, dark, selected, focus, pattern, leader = null, design,
}) {
  const ordered = services.filter(s => !hidden.has(s.id)).sort((a, b) =>
    (routes.get(a.id)?.rank ?? 0) - (routes.get(b.id)?.rank ?? 0) || a.id.localeCompare(b.id));
  if (!ordered.length) return null;
  const matching = service => service.id === focus && (!pattern || service.calls.some(call => call.pattern === pattern));
  let visible = ordered.slice(0, maxDots);
  const priority = ordered.find(matching);
  if (priority && !visible.includes(priority)) visible = [...visible.slice(0, -1), priority];
  const radius=design?design.stations.radius:dotRadius;
  const pen=design?design.stations.outline:1.65;
  const spacing=Math.max(8.5,2*radius+2),height=Math.max(17,2*radius+8);
  const overflow = ordered.length - visible.length, extra = overflow ? 17 + Math.floor(Math.log10(overflow)) * 5 : 0;
  const span = visible.length * spacing + extra, width = Math.max(height + 3, span + 11, minWidth);
  const angle = axis ? radians(Math.atan2(axis[1][1] - axis[0][1], axis[1][0] - axis[0][0])) : 0;
  const dots = visible.map((service, i) => {
    const route = routes.get(service.id);
    return {id: service.id, x: -span / 2 + (i + .5) * spacing, color: design?designColor(design,route,service.id,dark):routeColor(route?.diagramColor, dark),
      alpha: focus && !matching(service) ? .32 : 1,
      title: [route?.code ?? service.id, route?.name, accessLabel(service)].filter(Boolean).join(' · ')};
  });
  const bounds = [Math.abs(Math.cos(angle)) * width / 2 + Math.abs(Math.sin(angle)) * height / 2,
    Math.abs(Math.sin(angle)) * width / 2 + Math.abs(Math.cos(angle)) * height / 2];
  return {id: station.id, name: displayStopName(station.name), stopIds: station.stopIds, at, angle, width, height, dots, overflow,
    overflowX: (span - extra) / 2, style: {...palette(dark),...(!dark&&design?{fill:design.stations.fill}:{})}, radius, pen, selected, leader, services: ordered.map(s => s.id),
    box: [at[0] - bounds[0], at[1] - bounds[1], at[0] + bounds[0], at[1] + bounds[1]]};
}

export function drawStationSymbol(ctx, symbol) {
  const {at, angle, width, height, dots, style, leader} = symbol;
  ctx.save();
  ctx.lineWidth = symbol.pen;
  ctx.strokeStyle = symbol.selected ? style.selected : style.outline;
  if (leader) {
    ctx.beginPath();
    ctx.moveTo(...leader);
    ctx.lineTo(...at);
    ctx.stroke();
  }
  ctx.translate(...at);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.roundRect(-width / 2, -height / 2, width, height, height / 2);
  ctx.fillStyle = style.fill;
  ctx.fill();
  ctx.stroke();
  for (const dot of dots) {
    ctx.beginPath();
    ctx.globalAlpha = dot.alpha;
    ctx.fillStyle = dot.color;
    ctx.arc(dot.x, 0, symbol.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  if (symbol.overflow) {
    ctx.globalAlpha = 1;
    ctx.font = '700 8px "PT Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = style.text;
    ctx.fillText('+' + symbol.overflow, symbol.overflowX, 0);
  }
  ctx.restore();
}

export function stationSymbolSvg(symbol, escape) {
  const {at, angle, width, height, dots, style, leader} = symbol;
  const line = leader ? '<path d="M' + leader.join(' ') + 'L' + at.join(' ') + '" fill="none" stroke="' + style.outline + '"/>' : '';
  return line + '<g data-station="' + escape(symbol.id) + '" data-services="' + escape(JSON.stringify(symbol.services)) +
    '" data-platforms="' + escape(JSON.stringify(symbol.stopIds)) + '" transform="translate(' + at.join(' ') + ') rotate(' +
    angle * 180 / Math.PI + ')"><title>' + escape(symbol.name) + '</title><rect x="' + -width / 2 + '" y="' + -height / 2 +
    '" width="' + width + '" height="' + height + '" rx="' + height / 2 + '" fill="' + style.fill + '" stroke="' +
    (symbol.selected ? style.selected : style.outline) + '" stroke-width="'+symbol.pen+'"/>' +
    dots.map(dot => '<circle data-route="' + escape(dot.id) + '" cx="' + dot.x + '" r="' + symbol.radius + '" fill="' + dot.color +
      '" opacity="' + dot.alpha + '"><title>' + escape(dot.title) + '</title></circle>').join('') +
    (symbol.overflow ? '<text x="' + symbol.overflowX + '" y="0" fill="' + style.text +
      '" text-anchor="middle" font-size="8" font-weight="700">+' + symbol.overflow + '</text>' : '') + '</g>';
}

export function stationSymbolHit(symbol, x, y, fine = false) {
  const dx = x - symbol.at[0], dy = y - symbol.at[1], c = Math.cos(symbol.angle), s = Math.sin(symbol.angle);
  const u = dx * c + dy * s, v = dy * c - dx * s, radius = symbol.height / 2;
  if (Math.hypot(Math.max(0, Math.abs(u) - symbol.width / 2 + radius), v) > radius + (fine ? 2 : 6)) return null;
  const dot = fine && symbol.dots.find(d => Math.hypot(u - d.x, v) <= Math.max(3.7,symbol.radius+1));
  return dot ? {type: 'route', id: dot.id, title: dot.title} : {type: 'station', id: symbol.id, title: symbol.name};
}
