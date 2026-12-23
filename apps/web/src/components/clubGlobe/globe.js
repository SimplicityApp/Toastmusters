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

/** Two markers closer than this would touch, so their clubs share one. */
export const MARKER_GAP_PX = 18;

/** How far a popped-up marker stands off the surface, in globe radii. */
export const PIN_HEIGHT = 0.09;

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

const LABEL_GAP = 16;
const LABEL_TURN = 4; // s on screen, before a label lets one that is waiting go first
const STAGE_EDGE = 4;

const apart = (a, b) => a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom;

/**
 * Which labels to show, and where. The marker nearest the middle goes first,
 * and each label takes the first spot around its marker that covers no other
 * label and no other marker that has popped up, so it is always plain which
 * club a label names. One with no free spot waits its turn, and goes ahead of
 * those that have had theirs: where clubs are close together, all get named.
 *
 * @param {ReturnType<typeof markersIn>} markers
 * @param {Object} options
 * @param {number} options.width - of the square stage, in px
 * @param {number} options.limit - the most labels at once
 * @param {(id: string) => {width: number, height: number}} options.sizeOf
 * @param {string|null} [options.openId] - the marker being pointed at. Its
 *   label comes first and always shows, over other markers if it must
 * @param {Map<string, {spot: number}>} [options.shown] - the labels on screen
 *   now: each keeps its place and its spot if it can, so labels don't jump
 * @param {Map<string, number>} [options.had] - see countTurns
 * @returns {Map<string, {left: number, top: number, spot: number}>}
 */
export function placeLabels(markers, { width, limit, sizeOf, openId = null, shown = new Map(), had = new Map() }) {
  const rank = ({ cluster: { id }, centered }) => {
    if (id === openId) return 10;
    return centered + (shown.has(id) ? 0.05 : 0) - (had.get(id) >= LABEL_TURN ? 1 : 0);
  };
  const queue = markers
    .filter(({ cluster, pop, z }) => pop >= LABEL_POP || (cluster.id === openId && z > 0))
    .sort((a, b) => rank(b) - rank(a));
  const heads = queue.map(({ cluster, x, y }) => ({ id: cluster.id, left: x - 10, right: x + 10, top: y - 10, bottom: y + 10 }));
  const placed = [];

  for (const { cluster, x, y } of queue) {
    if (placed.length >= limit) break;
    const { id } = cluster;
    const size = sizeOf(id);
    const furthest = { left: Math.max(STAGE_EDGE, width - STAGE_EDGE - size.width), top: Math.max(STAGE_EDGE, width - STAGE_EDGE - size.height) };
    const boxAt = (spot) => {
      const { side, along } = SPOTS[spot];
      let left = clamp(x - size.width * along, STAGE_EDGE, furthest.left);
      let top = side === 'above' ? y - LABEL_GAP - size.height : y + LABEL_GAP;
      if (along === undefined) {
        left = side === 'left' ? x - LABEL_GAP - size.width : x + LABEL_GAP;
        top = y - size.height / 2;
      }
      return { id, spot, left, top, right: left + size.width, bottom: top + size.height };
    };
    const fits = (box) => box.left >= STAGE_EDGE && box.left <= furthest.left
      && box.top >= STAGE_EDGE && box.top <= furthest.top
      && placed.every((other) => apart(box, other))
      && heads.every((head) => head.id === id || apart(box, head));

    const kept = shown.get(id)?.spot;
    const order = SPOTS.map((_, spot) => spot).sort((a, b) => (b === kept) - (a === kept));
    let box = order.map(boxAt).find(fits);
    if (!box && id === openId) {
      // A long list of clubs may fit on neither side of its marker: it goes over it.
      box = boxAt(y > width / 2 ? 0 : 3);
      box.top = clamp(box.top, STAGE_EDGE, furthest.top);
      box.bottom = box.top + size.height;
    }
    if (box) placed.push(box);
  }
  return new Map(placed.map(({ id, left, top, spot }) => [id, { left, top, spot }]));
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

/** The longitude to face for the most clubs in view: where a globe that doesn't turn should stop. */
export function busiestLongitude(clusters, tilt) {
  let best = { lon: 0, clubs: -1 };
  for (let lon = -180; lon < 180; lon += 5) {
    const clubs = markersIn(clusters, { lon, tilt }, { radius: 1, center: 0 }).reduce((sum, { cluster, pop }) => sum + pop * cluster.clubs.length, 0);
    if (clubs > best.clubs) best = { lon, clubs };
  }
  return best.lon;
}
