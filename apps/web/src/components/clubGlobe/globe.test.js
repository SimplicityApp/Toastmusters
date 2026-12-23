import clubs from '../../data/clubs.json';
import {
  LABEL_POP, MARKER_GAP_PX, busiestLongitude, clusterClubs, countTurns, gridPoints, landVectors, markerAt, markersIn,
  placeLabels, popOf, rotation, sharedPlace, toVector, turn,
} from './globe';
import { LAND_BITS } from './landDots';

const near = (vector, expected) => vector.forEach((n, axis) => expect(n).toBeCloseTo(expected[axis], 6));
const place = (lat, lon, more) => ({ name: `Club ${lat} ${lon}`, number: `${lat}${lon}`, city: 'Here', country: 'There', lat, lon, ...more });
const stage = (width) => ({ radius: width * 0.42, center: width / 2 });

describe('turning the globe', () => {
  it('puts the longitude it faces in the middle, east to the right and north up', () => {
    const spin = rotation({ lon: 100, tilt: 0 });
    near(turn(toVector({ lat: 0, lon: 100 }), spin), [0, 0, 1]);
    near(turn(toVector({ lat: 0, lon: 190 }), spin), [1, 0, 0]);
    near(turn(toVector({ lat: 90, lon: 0 }), spin), [0, 1, 0]);
    near(turn(toVector({ lat: 0, lon: -80 }), spin), [0, 0, -1]);
  });

  it('leans the north pole towards the viewer', () => {
    near(turn(toVector({ lat: 20, lon: 5 }), rotation({ lon: 5, tilt: 20 })), [0, 0, 1]);
    expect(turn([0, 1, 0], rotation({ lon: 0, tilt: 20 }))[2]).toBeGreaterThan(0);
  });
});

describe('the land dots', () => {
  const land = landVectors(LAND_BITS);
  const isLand = (lat, lon) => {
    const [x, y, z] = toVector({ lat, lon });
    let best = -1;
    for (let i = 0; i < land.length; i += 3) best = Math.max(best, land[i] * x + land[i + 1] * y + land[i + 2] * z);
    return best > Math.cos((1.6 * Math.PI) / 180);
  };

  it('has one bit for each point of the grid', () => {
    expect(atob(LAND_BITS)).toHaveLength(Math.ceil(gridPoints().length / 8));
  });

  it.each([['the Sahara', 23, 10], ['Kansas', 38, -98], ['Australia', -25, 134], ['Brazil', -10, -52], ['Siberia', 62, 100]])('is land in %s', (_, lat, lon) => {
    expect(isLand(lat, lon)).toBe(true);
  });

  it.each([['the Atlantic', 30, -45], ['the Pacific', 0, -140], ['the Indian Ocean', -25, 80]])('is sea in %s', (_, lat, lon) => {
    expect(isLand(lat, lon)).toBe(false);
  });
});

describe('clusterClubs', () => {
  it('groups clubs whose markers would touch, and more of them on a smaller globe', () => {
    const list = [place(37.4, -122), place(37.7, -122.1), place(34.1, -118.3), place(5.6, -0.2)];
    const sizes = (radius) => clusterClubs(list, radius).map((c) => c.clubs.length).sort();
    expect(sizes(2000)).toEqual([1, 1, 2]);
    expect(sizes(150)).toEqual([1, 3]);
  });

  it.each([110, 160, 227])('leaves no two markers closer than a marker, and loses no club, at a radius of %i px', (radius) => {
    const clusters = clusterClubs(clubs, radius);
    expect(clusters.flatMap((c) => c.clubs).map((c) => c.number).sort()).toEqual(clubs.map((c) => c.number).sort());
    clusters.forEach((a, i) => clusters.slice(i + 1).forEach((b) => {
      const angle = Math.acos(a.vector.reduce((sum, n, axis) => sum + n * b.vector[axis], 0));
      expect(angle * radius).toBeGreaterThanOrEqual(MARKER_GAP_PX - 1e-6);
    }));
  });

  it('groups across the 180th meridian', () => {
    expect(clusterClubs([place(-17, 179.5), place(-17, -179.5)], 200)).toHaveLength(1);
  });
});

describe('sharedPlace', () => {
  const at = (city, region, country) => ({ city, region, country });
  it.each([
    ['the city', [at('Santa Clara', 'California', 'United States'), at('Santa Clara', 'California', 'United States')], 'Santa Clara, United States'],
    ['the region', [at('Santa Clara', 'California', 'United States'), at('Hayward', 'California', 'United States')], 'California, United States'],
    ['the country', [at('Kozhikode', 'Kerala', 'India'), at('Bangalore', 'Karnataka', 'India')], 'India'],
    ['two countries', [at('Montreal', 'Quebec', 'Canada'), at('Columbus', 'Ohio', 'United States')], 'Canada and United States'],
    ['more countries', [at('A', undefined, 'Benin'), at('B', undefined, 'Togo'), at('C', undefined, 'Ghana')], '3 countries'],
  ])('names %s the clubs have in common', (_, list, expected) => {
    expect(sharedPlace(list)).toBe(expected);
  });
});

describe('popping up', () => {
  it('grows as a club comes round, is full in the middle and shrinks as it leaves', () => {
    const [cluster] = clusterClubs([place(40, 0)], 200);
    const pops = [-95, -60, -40, 0, 40, 60, 95].map((lon) => markersIn([cluster], { lon, tilt: 16 }, stage(500))[0].pop);
    expect(pops[0]).toBe(0);
    expect(pops[1]).toBeLessThan(pops[2]);
    expect(pops[2]).toBeLessThan(1);
    expect(pops[3]).toBe(1);
    pops.forEach((pop, i) => expect(pop).toBeCloseTo(pops[pops.length - 1 - i], 6));
  });

  it('is full for every club in the middle, however far north or south', () => {
    for (const lat of [-45, -30, 0, 45, 60]) {
      const [marker] = markersIn(clusterClubs([place(lat, 20)], 200), { lon: 20, tilt: 16 }, stage(500));
      expect(marker.pop).toBe(1);
      expect(Math.hypot(marker.x - marker.footX, marker.y - marker.footY)).toBeGreaterThan(3);
    }
  });

  it('is nothing on the far side', () => {
    expect(popOf(-0.2, 1)).toBe(0);
  });
});

describe('markerAt', () => {
  const markers = markersIn(clusterClubs([place(0, 0), place(0, 12), place(0, 180)], 210), { lon: 0, tilt: 0 }, stage(500));
  it('finds the nearest marker in front within reach', () => {
    expect(markerAt(markers, 252, 250).cluster.clubs[0].lon).toBe(0);
    expect(markerAt(markers, markers[1].x + 20, 250).cluster.clubs[0].lon).toBe(12);
    expect(markerAt(markers, 250, 320)).toBeNull();
  });
  it('never finds one on the far side', () => {
    expect(markerAt(markers.filter((m) => m.z < 0), 250, 250)).toBeNull();
  });
});

describe('placeLabels', () => {
  const size = { width: 200, height: 52 };
  const boxes = (labels, sizeOf) => [...labels].map(([id, { left, top }]) => ({ id, left, top, right: left + sizeOf(id).width, bottom: top + sizeOf(id).height }));
  const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

  // The real clubs, on a small phone, a phone and a desktop, over one whole turn.
  // The sizes are the browser's: a group's label is short, and a long name takes
  // a third line on a phone.
  it.each([[288, 1, 2, 184], [343, 2, 2, 184], [540, 2, 3, 240]])(
    'on a %i px globe, shows every marker\'s label for at least %i s a turn, covering nothing',
    (width, least, limit, widest) => {
      const clusters = clusterClubs(clubs, stage(width).radius);
      const seconds = new Map(clusters.map((c) => [c.id, 0]));
      const had = new Map();
      const sizeOf = (id) => {
        const here = clusters.find((c) => c.id === id).clubs;
        if (here.length > 1) return { width: 173, height: 54 };
        return { width: widest, height: widest < 240 && here[0].name.length > 36 ? 105 : 71 };
      };
      const perStep = 0.05; // s, at 8 degrees a second
      let shown = new Map();
      for (let t = 0; t < 45; t += perStep) {
        const markers = markersIn(clusters, { lon: 15 - 8 * t, tilt: 16 }, stage(width));
        shown = placeLabels(markers, { width, limit, sizeOf, shown, had });
        countTurns(had, markers, shown, perStep);
        const placed = boxes(shown, sizeOf);
        expect(placed.length).toBeLessThanOrEqual(limit);
        placed.forEach((box, i) => {
          seconds.set(box.id, seconds.get(box.id) + perStep);
          expect(box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= width).toBe(true);
          placed.slice(i + 1).forEach((other) => expect(overlap(box, other)).toBe(false));
          markers.filter((m) => m.pop >= LABEL_POP && m.cluster.id !== box.id)
            .forEach(({ x, y }) => expect(overlap(box, { left: x - 8, right: x + 8, top: y - 8, bottom: y + 8 })).toBe(false));
        });
      }
      const rare = [...seconds].filter(([, s]) => s < least).map(([id, s]) => `${clusters.find((c) => c.id === id).clubs.map((c) => c.name)}: ${s.toFixed(1)}s`);
      expect(rare).toEqual([]);
    },
  );

  it('puts the marker being pointed at first, even near the edge', () => {
    const clusters = clusterClubs([place(0, 0), place(0, 70)], 210);
    const markers = markersIn(clusters, { lon: 0, tilt: 0 }, stage(500));
    const options = { width: 500, limit: 1, sizeOf: () => size };
    expect([...placeLabels(markers, options).keys()]).toEqual([clusters[0].id]);
    expect([...placeLabels(markers, { ...options, openId: clusters[1].id }).keys()]).toEqual([clusters[1].id]);
  });

  it('gives a waiting label its turn once the other has had one, until its club comes round again', () => {
    // Two clubs so close that only one label fits.
    const clusters = clusterClubs([place(0, 0), place(0, 10)], 210);
    const [near, waiting] = clusters.map((c) => c.id);
    const at = (lon) => markersIn(clusters, { lon, tilt: 0 }, stage(500));
    const had = new Map();
    let shown = new Map();
    const pass = (lon) => {
      shown = placeLabels(at(lon), { width: 500, limit: 1, sizeOf: () => size, shown, had });
      countTurns(had, at(lon), shown, 1);
      return [...shown.keys()];
    };
    expect([1, 2, 3, 4].map(() => pass(0))).toEqual([[near], [near], [near], [near]]);
    expect(pass(0)).toEqual([waiting]);
    pass(180);
    expect(had.size).toBe(0);
    expect(pass(0)).toEqual([near]);
  });

  it('puts a label beside its marker when there is no room above or below', () => {
    const clusters = clusterClubs([place(0, 0)], 210);
    const markers = markersIn(clusters, { lon: 0, tilt: 0 }, stage(500));
    const { left, top } = placeLabels(markers, { width: 500, limit: 1, sizeOf: () => ({ width: 100, height: 240 }) }).get(clusters[0].id);
    expect(left + 100).toBeLessThan(250);
    expect(top).toBeCloseTo(130, 0);
  });

  it('keeps a long open list inside the stage when neither side has room', () => {
    const clusters = clusterClubs([place(0, 0)], 140);
    const markers = markersIn(clusters, { lon: 0, tilt: 0 }, stage(340));
    const { left, top } = placeLabels(markers, { width: 340, limit: 2, sizeOf: () => ({ width: 184, height: 220 }), openId: clusters[0].id }).get(clusters[0].id);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + 220).toBeLessThanOrEqual(340);
  });
});

it('stops a globe that does not turn where the most clubs are in view', () => {
  const lon = busiestLongitude(clusterClubs([place(37, -122), place(40, -83), place(45, -73), place(35, 139)], 200), 16);
  expect(lon).toBeGreaterThan(-120);
  expect(lon).toBeLessThan(-70);
});
