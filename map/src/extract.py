"""Pull map layers out of a Saskatchewan .osm.pbf into one compact JSON file.

usage: python -I extract.py <input.osm.pbf> <output.json>

Layers
  roads   - every drivable street in the Saskatoon area (city bbox), named
  water   - lakes / river polygons in the Saskatoon area, plus big lakes province-wide
  parks   - parks in the Saskatoon area
  hwys    - motorway/trunk/primary/secondary across the province
  places  - cities, towns, villages (and hamlets) across the province

Coordinates are integers of 1e-5 degrees, delta-encoded: [lat0, lng0, dlat1, dlng1, ...].
"""
import json, math, sys
import osmium

CITY = (51.98, -106.95, 52.36, -106.40)   # south, west, north, east
ROAD_CLASS = {
    'motorway': 0, 'trunk': 0, 'motorway_link': 0, 'trunk_link': 0,
    'primary': 1, 'primary_link': 1,
    'secondary': 2, 'secondary_link': 2,
    'tertiary': 3, 'tertiary_link': 3,
    'unclassified': 4, 'residential': 4, 'living_street': 4, 'road': 4,
}
HWY_CLASS = {'motorway': 0, 'trunk': 0, 'primary': 1, 'secondary': 2}
PLACE_CLASS = {'city': 0, 'town': 1, 'village': 2, 'hamlet': 3}


def in_city(lat, lng):
    return CITY[0] <= lat <= CITY[2] and CITY[1] <= lng <= CITY[3]


def simplify(pts, tol):
    """Douglas-Peucker on (lat, lng) pairs, tolerance in degrees (lng scaled by cos(lat))."""
    if len(pts) < 3:
        return pts
    k = math.cos(math.radians(pts[0][0]))
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ay, ax = pts[a][0], pts[a][1] * k
        by, bx = pts[b][0], pts[b][1] * k
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        best, idx = -1.0, -1
        for i in range(a + 1, b):
            py, px = pts[i][0], pts[i][1] * k
            if L == 0:
                d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L))
                d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d > best:
                best, idx = d, i
        if idx >= 0 and best > tol * tol:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    return [p for p, k2 in zip(pts, keep) if k2]


def enc(pts):
    out, plat, plng = [], 0, 0
    for lat, lng in pts:
        a, b = round(lat * 1e5), round(lng * 1e5)
        out += [a - plat, b - plng]
        plat, plng = a, b
    return out


def ring_area_km2(pts):
    if len(pts) < 3:
        return 0.0
    k = math.cos(math.radians(pts[0][0]))
    s = 0.0
    for i in range(len(pts)):
        y1, x1 = pts[i]
        y2, x2 = pts[(i + 1) % len(pts)]
        s += x1 * k * y2 - x2 * k * y1
    return abs(s) / 2 * 111.32 * 111.32


class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.roads, self.hwys, self.places, self.water, self.parks, self.buildings = [], [], [], [], [], []
        self.street_ix, self.addr = {}, []

    def add_addr(self, tags, lat, lng):
        num, street = tags.get('addr:housenumber'), tags.get('addr:street')
        if not num or not street or not in_city(lat, lng):
            return
        si = self.street_ix.setdefault(street, len(self.street_ix))
        self.addr += [si, num, round(lat * 1e5), round(lng * 1e5)]

    def node(self, n):
        if 'addr:housenumber' in n.tags and n.location.valid():
            self.add_addr(n.tags, n.location.lat, n.location.lon)
        c = PLACE_CLASS.get(n.tags.get('place'))
        name = n.tags.get('name')
        if c is None or not name or not n.location.valid():
            return
        pop = n.tags.get('population', '')
        self.places.append({'c': c, 'n': name, 'p': [round(n.location.lat * 1e5), round(n.location.lon * 1e5)],
                            'pop': int(pop) if pop.isdigit() else 0})

    def way(self, w):
        hw = w.tags.get('highway')
        if hw is None:
            if 'building' in w.tags and w.is_closed() and len(w.nodes) >= 4:
                try:
                    pts = [(nd.location.lat, nd.location.lon) for nd in w.nodes]
                except osmium.InvalidLocationError:
                    return
                if in_city(*pts[0]):
                    f = {'p': enc(simplify(pts[:-1], 0.000004))}
                    num = w.tags.get('addr:housenumber')
                    if num:
                        f['n'] = num
                        ring = pts[:-1]
                        self.add_addr(w.tags, sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring))
                    self.buildings.append(f)
            return
        try:
            pts = [(nd.location.lat, nd.location.lon) for nd in w.nodes]
        except osmium.InvalidLocationError:
            return
        if len(pts) < 2:
            return
        name = w.tags.get('name', '')
        ref = w.tags.get('ref', '')
        if hw in ROAD_CLASS and any(in_city(*p) for p in pts):
            self.roads.append({'c': ROAD_CLASS[hw], 'n': name, 'p': enc(simplify(pts, 0.00001))})
        if hw in HWY_CLASS:
            self.hwys.append({'c': HWY_CLASS[hw], 'n': ref or name, 'p': enc(simplify(pts, 0.00005))})

    def area(self, a):
        t = a.tags
        is_water = t.get('natural') == 'water' or t.get('waterway') == 'riverbank' or t.get('landuse') == 'reservoir'
        is_park = t.get('leisure') == 'park'
        if not (is_water or is_park):
            return
        for outer in a.outer_rings():
            try:
                ring = [(nd.lat, nd.lon) for nd in outer]
            except osmium.InvalidLocationError:
                continue
            if len(ring) < 4:
                continue
            city = any(in_city(*p) for p in ring[:: max(1, len(ring) // 20)]) or in_city(*ring[0])
            holes = []
            for inner in a.inner_rings(outer):
                try:
                    holes.append([(nd.lat, nd.lon) for nd in inner])
                except osmium.InvalidLocationError:
                    pass
            if city:
                tol = 0.00002
            elif is_water and ring_area_km2(ring) > 4:
                tol = 0.0008
            else:
                continue
            feat = {'p': enc(simplify(ring, tol)),
                    'h': [enc(simplify(h, tol)) for h in holes if len(h) > 3 and (city or ring_area_km2(h) > 1)]}
            if not feat['h']:
                del feat['h']
            (self.water if is_water else self.parks).append(feat)


def main(src, dst):
    h = H()
    h.apply_file(src, locations=True, idx='flex_mem')
    out = {'v': 1, 'city': CITY, 'roads': h.roads, 'hwys': h.hwys, 'places': h.places,
           'water': h.water, 'parks': h.parks, 'buildings': h.buildings,
           'addr': {'streets': sorted(h.street_ix, key=h.street_ix.get), 'a': h.addr},
           'attribution': 'Map data (c) OpenStreetMap contributors, ODbL'}
    with open(dst, 'w') as f:
        json.dump(out, f, separators=(',', ':'), ensure_ascii=False)
    print({k: len(v) for k, v in out.items() if isinstance(v, list)})


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
