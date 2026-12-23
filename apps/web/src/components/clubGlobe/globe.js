/**
 * The geometry of the club globe: where a place lands on screen, which clubs
 * share a marker, how far a marker has popped up, and which labels fit. No DOM
 * and no React here, so all of it is unit-tested (globe.test.js), and
 * scripts/generate-globe-land.mjs walks the same grid as the browser.
 *
 * Screen directions: x to the right, y up, z towards the viewer. The globe is
 * seen from infinitely far away (orthographic), so a point is in front when
 * z > 0, and z is 1 at the middle of the disc and 0 at its edge.
 */
import { clubPlace, countriesOf } from '../../data/clubs.js';

const RAD = Math.PI / 180;

/** Degrees between land dots. Changing it means generating landDots.js again. */
export const GRID_STEP = 2;

/** Two markers closer than this would run into each other, so their clubs share one. */
export const MARKER_GAP_PX = 17;

/** How far a popped-up marker stands off the surface, in globe radii. */
export const PIN_HEIGHT = 0.09;

/**
 * From this stage width up, the clubs that share a marker are pulled apart: a
 * card for each, fanned out beside the marker on lines of their own. A
 * narrower stage has no room beside a marker, and lists them on one label.
 */
export const FAN_FROM_PX = 440;

/** Labels appear once a marker has popped up this much. */
export const LABEL_POP = 0.4;

const clamp = (n, min, max) => Math.min(Math.max(n, min), max);

export function smoothstep(from, to, n) {
  const t = clamp((n - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}

/** The even grid the land dots sit on, south to north. */
export function gridPoints() {
  const points = [];
  for (let row = 0; row < 180 / GRID_STEP; row += 1) {
    const lat = -90 + GRID_STEP * (row + 0.5);
    const count = Math.max(1, Math.round((360 * Math.cos(lat * RAD)) / GRID_STEP));
    for (let i = 0; i < count; i += 1) {
      // Every other row starts half a step along, so the dots don't line up in columns.
      points.push({ lat, lon: -180 + (360 * (i + (row % 2) / 2)) / count });
    }
  }
  return points;
}

/** The land dots' positions as x, y, z triples, from the packed bits of landDots.js. */
export function landVectors(bits) {
  const bytes = Uint8Array.from(atob(bits), (c) => c.charCodeAt(0));
  const land = gridPoints().filter((_, i) => bytes[i >> 3] & (1 << (i & 7)));
  const out = new Float32Array(land.length * 3);
  land.forEach((point, i) => out.set(toVector(point), i * 3));
  return out;
}

/** A place as a point on the unit sphere, with 0°N 0°E facing the viewer. */
export function toVector({ lat, lon }) {
  const across = Math.cos(lat * RAD);
  return [across * Math.sin(lon * RAD), Math.sin(lat * RAD), across * Math.cos(lon * RAD)];
}

/**
 * The turn that brings `view` (the longitude facing the viewer, and how far
 * the north pole leans towards them) to the front, ready for turn().
 */
export function rotation({ lon, tilt }) {
  return { sinLon: Math.sin(lon * RAD), cosLon: Math.cos(lon * RAD), sinTilt: Math.sin(tilt * RAD), cosTilt: Math.cos(tilt * RAD) };
}

export function turn([x, y, z], { sinLon, cosLon, sinTilt, cosTilt }) {
  const depth = x * sinLon + z * cosLon;
  return [x * cosLon - z * sinLon, y * cosTilt - depth * sinTilt, y * sinTilt + depth * cosTilt];
}

/**
 * Clubs grouped into markers: the two nearest groups merge until every pair is
 * at least a marker's width apart on a globe of `radius` pixels. A smaller
 * globe therefore groups more.
 *
 * @returns {Array<{id: string, clubs: Object[], vector: number[]}>}
 */
export function clusterClubs(clubs, radius) {
  const reach = Math.cos(Math.min(MARKER_GAP_PX / radius, Math.PI / 4));
  const groups = clubs.map((club) => ({ clubs: [club], vector: toVector(club) }));
  for (;;) {
    let best = reach;
    let pair = null;
    for (let i = 0; i < groups.length; i += 1) {
      for (let j = i + 1; j < groups.length; j += 1) {
        const [a, b] = [groups[i].vector, groups[j].vector];
        const closeness = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        if (closeness > best) {
          best = closeness;
          pair = [i, j];
        }
      }
    }
    if (!pair) break;
    const [into, from] = [groups[pair[0]], groups[pair[1]]];
    const sum = into.vector.map((n, axis) => n * into.clubs.length + from.vector[axis] * from.clubs.length);
    const length = Math.hypot(...sum);
    into.vector = sum.map((n) => n / length);
    into.clubs = [...into.clubs, ...from.clubs];
    groups.splice(pair[1], 1);
  }
  return groups.map((group) => ({ ...group, id: group.clubs.map((club) => club.number).join('-') }));
}

/** The smallest place a marker's clubs have in common. */
export function sharedPlace(clubs) {
  const [first] = clubs;
  const same = (field) => clubs.every((club) => club[field] === first[field]);
  if (!same('country')) {
    const countries = countriesOf(clubs);
    return countries.length === 2 ? countries.join(' and ') : `${countries.length} countries`;
  }
  if (clubs.length === 1) return clubPlace(first);
  if (first.region && same('region')) return same('city') ? `${first.city}, ${first.country}` : `${first.region}, ${first.country}`;
  return same('city') ? `${first.city}, ${first.country}` : first.country;
}

/**
 * How far a marker has popped up, 0 to 1, from where it stands on the turning
 * globe: growing as it comes round, full near the middle, shrinking as it
 * leaves. Measured against the most this marker can face the viewer (`best`),
 * so a club far north or south pops up as fully as one on the equator.
 */
export function popOf(z, best) {
  return z <= 0 ? 0 : smoothstep(0.55, 0.92, z / Math.max(best, 0.25));
}

/**
 * Every marker as it stands in this view: its foot on the surface and its head
 * (x, y) in stage pixels, how much it faces the viewer (z), and how far it has
 * popped up.
 */
export function markersIn(clusters, view, { radius, center }) {
  const spin = rotation(view);
  return clusters.map((cluster) => {
    const [x, y, z] = turn(cluster.vector, spin);
    const latitude = Math.asin(clamp(cluster.vector[1], -1, 1)) / RAD;
    const best = Math.cos((latitude - view.tilt) * RAD);
    const pop = popOf(z, best);
    const out = radius * (1 + PIN_HEIGHT * pop);
    return {
      cluster,
      z,
      pop,
      // 1 when the marker is as near the middle as it gets.
      centered: z / Math.max(best, 0.25),
      footX: center + x * radius,
      footY: center - y * radius,
      x: center + x * out,
      y: center - y * out,
    };
  });
}

/** The marker under a pointer: the nearest one in front within `reach` px, or null. */
export function markerAt(markers, x, y, reach = 24) {
  let nearest = null;
  let distance = reach;
  for (const marker of markers) {
    const away = Math.hypot(marker.x - x, marker.y - y);
    if (marker.z > 0.1 && away <= distance) {
      nearest = marker;
      distance = away;
    }
  }
  return nearest;
}

/**
 * Where a label may sit around its marker, best first: above or below, centred
 * on it or reaching to one side, then beside it. `along` is how much of the
 * label is left of the marker.
 */
const SPOTS = [
  { side: 'above', along: 0.5 },
  { side: 'above', along: 0.12 },
  { side: 'above', along: 0.88 },
  { side: 'below', along: 0.5 },
  { side: 'below', along: 0.12 },
  { side: 'below', along: 0.88 },
  { side: 'left' },
  { side: 'right' },
];

/**
 * Where a fan of cards may sit: always beside its marker, so every card has a
 * line of its own to it. `along` is how much of the fan is above the marker;
 * it slides up or down to make room for others.
 */
const FAN_SPOTS = [0.5, 0.8, 0.2, 1, 0].flatMap((along) => [{ side: 'left', along }, { side: 'right', along }]);

const LABEL_GAP = 16;
const FAN_GAP = 44; // room for the lines
// Seconds on screen before a label lets one that is waiting go first: long
// enough to read, so a little more for each club it names.
const labelTurn = (cluster) => 2.5 + cluster.clubs.length / 2;
const STAGE_EDGE = 4;

const apart = (a, b) => a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom;

/**
 * Which labels to show, and where. Shared markers go first, then the ones
 * nearest the middle, and each label takes the first spot around its marker that covers no other
 * label and no other marker that has popped up, so it is always plain which
 * club a label names. One with no free spot waits its turn, and goes ahead of
 * those that have had theirs: where clubs are close together, all get named.
 * Where no spot is free, a label may cover a neighbour that has none up, and
 * that one stays quiet until it is clear again.
 *
 * @param {ReturnType<typeof markersIn>} markers
 * @param {Object} options
 * @param {number} options.width - of the square stage, in px
 * @param {number} options.limit - the most labels at once
 * @param {(id: string) => {width: number, height: number, fan?: boolean}} options.sizeOf
 * @param {string|null} [options.openId] - the marker being pointed at. Its
 *   label comes first and always shows, over other markers if it must
 * @param {Map<string, {spot: number}>} [options.shown] - the labels on screen
 *   now: each keeps its place and its spot if it can, so labels don't jump
 * @param {Map<string, number>} [options.had] - see countTurns
 * @returns {Map<string, {left: number, top: number, spot: number, side: string}>}
 */
export function placeLabels(markers, { width, limit, sizeOf, openId = null, shown = new Map(), had = new Map() }) {
  const rank = ({ cluster, centered }) => {
    const { id } = cluster;
    if (id === openId) return 10;
    // Clubs that share a marker go before one that has its own: more to name,
    // and fewer places on the way round where they all fit.
    return centered + (cluster.clubs.length > 1 ? 0.2 + cluster.clubs.length / 10 : 0) + (shown.has(id) ? 0.05 : 0) - (had.get(id) >= labelTurn(cluster) ? 1 : 0);
  };
  const queue = markers
    .filter(({ cluster, pop, z }) => pop >= LABEL_POP || (cluster.id === openId && z > 0))
    .sort((a, b) => rank(b) - rank(a));
  const heads = new Map(queue.map(({ cluster, x, y }) => [cluster.id, { left: x - 10, right: x + 10, top: y - 10, bottom: y + 10 }]));
  const placed = [];

  for (const { cluster, x, y } of queue) {
    if (placed.length >= limit) break;
    const { id } = cluster;
    if (id !== openId && placed.some((other) => !apart(other, heads.get(id)))) continue;
    const size = sizeOf(id);
    const shared = cluster.clubs.length > 1;
    const furthest = { left: Math.max(STAGE_EDGE, width - STAGE_EDGE - size.width), top: Math.max(STAGE_EDGE, width - STAGE_EDGE - size.height) };
    const spots = size.fan ? FAN_SPOTS : SPOTS;
    const boxAt = (spot) => {
      const { side, along } = spots[spot];
      if (size.fan) {
        const start = side === 'left' ? x - FAN_GAP - size.width : x + FAN_GAP;
        const top = clamp(y - size.height * along, STAGE_EDGE, furthest.top);
        return { id, spot, side, left: start, top, right: start + size.width, bottom: top + size.height };
      }
      let left = clamp(x - size.width * along, STAGE_EDGE, furthest.left);
      let top = side === 'above' ? y - LABEL_GAP - size.height : y + LABEL_GAP;
      if (along === undefined) {
        left = side === 'left' ? x - LABEL_GAP - size.width : x + LABEL_GAP;
        top = y - size.height / 2;
        if (shared) top = clamp(top, STAGE_EDGE, furthest.top);
      }
      return { id, spot, side, left, top, right: left + size.width, bottom: top + size.height };
    };
    const fits = (box) => box.left >= STAGE_EDGE && box.left <= furthest.left
      && box.top >= STAGE_EDGE && box.top <= furthest.top
      && placed.every((other) => apart(box, other));
    const covers = (box) => [...heads].filter(([other, head]) => other !== id && !apart(box, head)).map(([other]) => other);

    const kept = shown.get(id)?.spot;
    const order = spots.map((_, spot) => spot).sort((a, b) => (b === kept) - (a === kept));
    const free = order.map(boxAt).filter(fits).map((box) => ({ box, covered: covers(box) }));
    let box = free.find(({ covered }) => !covered.length)?.box;
    if (!box || box.spot !== kept) {
      // Where it is now, if it can stay, then the spot that covers the fewest.
      const usable = free.filter(({ covered }) => !placed.some((label) => covered.includes(label.id)));
      box = usable.find((spot) => spot.box.spot === kept)?.box ?? box ?? usable.sort((a, b) => a.covered.length - b.covered.length)[0]?.box;
    }
    if (!box && id === openId) {
      // What is pointed at always shows. A fan goes to the side with more room,
      // and a list too long for either side of its marker goes over it.
      if (size.fan) box = boxAt(x > width / 2 ? 0 : 1);
      else box = boxAt(y > width / 2 ? 0 : 3);
      box.left = clamp(box.left, STAGE_EDGE, furthest.left);
      box.right = box.left + size.width;
      box.top = clamp(box.top, STAGE_EDGE, furthest.top);
      box.bottom = box.top + size.height;
    }
    if (box) placed.push(box);
  }
  return new Map(placed.map(({ id, left, top, spot, side }) => [id, { left, top, spot, side }]));
}

/**
 * Keeps `had`, how many seconds each label has been on screen since its marker
 * last came round, up to date with the labels just placed.
 */
export function countTurns(had, markers, shown, seconds) {
  for (const { cluster, pop } of markers) {
    if (pop < LABEL_POP) had.delete(cluster.id);
    else if (shown.has(cluster.id)) had.set(cluster.id, (had.get(cluster.id) ?? 0) + seconds);
  }
}

/**
 * The longitude to face for the most clubs named at once: where a globe that
 * doesn't turn should stop. Between two that name as many, the one with more
 * clubs in view. Takes placeLabels' width, limit and sizeOf, and the radius.
 */
export function busiestLongitude(clusters, tilt, { width, radius, limit, sizeOf }) {
  let best = { lon: 0, score: -1 };
  for (let lon = -180; lon < 180; lon += 5) {
    const markers = markersIn(clusters, { lon, tilt }, { radius, center: width / 2 });
    const named = placeLabels(markers, { width, limit, sizeOf });
    const score = markers.reduce((sum, { cluster, pop }) => sum + cluster.clubs.length * ((named.has(cluster.id) ? 1 : 0) + pop / 100), 0);
    if (score > best.score) best = { lon, score };
  }
  return best.lon;
}
