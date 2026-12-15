/* BJMap: draws an offline street map from OpenStreetMap data built into the page.
   Reusable: BJMap.layer(data) returns a Leaflet layer; BJMap.labels(map, data) adds town names.
   Data format: see extract.py (integer 1e-5 degree, delta-encoded coordinates). */
window.BJMap = (() => {
  const COL = {
    land: '#f5f3ee', water: '#a8cff0', park: '#d9ecc9', bld: '#e6e0d4', bldEdge: '#cfc6b5',
    fill: ['#2154b4', '#6f9ce6', '#c3d6f5', '#ffffff', '#ffffff'],
    edge: ['#173e86', '#3f6fbd', '#8aa6d6', '#b9c2d0', '#d0d5de'],
    label: '#2a3446'
  };
  const BASE_W = [10, 9, 8, 7, 6];          // road width in px at zoom 16
  const MIN_Z = [0, 7, 9, 12, 13];          // first zoom each road class shows
  const LABEL_Z = [13, 13, 14, 14, 15];     // first zoom each class gets street names

  function decode(p) {
    const m = new Float64Array(p.length);
    let a = 0, b = 0;
    for (let i = 0; i < p.length; i += 2) {
      a += p[i]; b += p[i + 1];
      const lat = a / 1e5, lng = b / 1e5, s = Math.sin(lat * Math.PI / 180);
      m[i] = (lng + 180) / 360;
      m[i + 1] = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
    }
    return m;
  }
  function bbox(m) {
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
    for (let i = 0; i < m.length; i += 2) {
      if (m[i] < x0) x0 = m[i]; if (m[i] > x1) x1 = m[i];
      if (m[i + 1] < y0) y0 = m[i + 1]; if (m[i + 1] > y1) y1 = m[i + 1];
    }
    return [x0, y0, x1, y1];
  }
  function prepLines(list) {
    return list.map(f => {
      const m = decode(f.p);
      let best = -1, ax = 0, ay = 0, ang = 0;
      for (let i = 0; i + 3 < m.length; i += 2) {
        const dx = m[i + 2] - m[i], dy = m[i + 3] - m[i + 1], d = dx * dx + dy * dy;
        if (d > best) { best = d; ax = (m[i] + m[i + 2]) / 2; ay = (m[i + 1] + m[i + 3]) / 2; ang = Math.atan2(dy, dx); }
      }
      if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
      return { c: f.c, n: f.n || '', m, bb: bbox(m), ax, ay, ang, len: Math.sqrt(best) };
    });
  }
  // clip a segment to the square [lo,hi]x[lo,hi] (Liang-Barsky); returns [x0,y0,x1,y1,length] or null
  function clip(x0, y0, x1, y1, lo, hi) {
    let t0 = 0, t1 = 1;
    const dx = x1 - x0, dy = y1 - y0;
    for (const [p, q] of [[-dx, x0 - lo], [dx, hi - x0], [-dy, y0 - lo], [dy, hi - y0]]) {
      if (p === 0) { if (q < 0) return null; continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; }
      else { if (t < t0) return null; if (t < t1) t1 = t; }
    }
    const a = [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
    return [...a, Math.hypot(a[2] - a[0], a[3] - a[1])];
  }
  function prepAreas(list) {
    return list.map(f => { const m = decode(f.p); return { m, h: (f.h || []).map(decode), bb: bbox(m) }; });
  }

  function layer(data) {
    const roads = prepLines(data.roads || []), hwys = prepLines(data.hwys || []);
    const water = prepAreas(data.water || []), parks = prepAreas(data.parks || []);
    const blds = (data.buildings || []).map(f => { const m = decode(f.p), bb = bbox(m); return { m, bb, n: f.n || '', cx: (bb[0] + bb[2]) / 2, cy: (bb[1] + bb[3]) / 2 }; });
    // buildings are many: bucket them on a grid so a tile only looks at its own few
    const G = 4096, grid = new Map();
    for (const b of blds) { const k = Math.floor(b.cx * G) + ',' + Math.floor(b.cy * G); (grid.get(k) || grid.set(k, []).get(k)).push(b); }
    const byClass = c => roads.filter(r => r.c === c);
    const roadsByClass = [0, 1, 2, 3, 4].map(byClass);
    const hwyByClass = [0, 1, 2].map(c => hwys.filter(r => r.c === c));

    const Layer = L.GridLayer.extend({
      createTile(coords) {
        const cv = document.createElement('canvas'), dpr = Math.min(window.devicePixelRatio || 1, 2);
        cv.width = cv.height = 256 * dpr;
        const ctx = cv.getContext('2d');
        ctx.scale(dpr, dpr);
        draw(ctx, coords);
        return cv;
      }
    });

    function draw(ctx, { x, y, z }) {
      const S = 256 * Math.pow(2, z), ox = x * 256, oy = y * 256, pad = 40 / S;
      const tb = [x * 256 / S - pad, y * 256 / S - pad, (x + 1) * 256 / S + pad, (y + 1) * 256 / S + pad];
      const hit = bb => bb[2] >= tb[0] && bb[0] <= tb[2] && bb[3] >= tb[1] && bb[1] <= tb[3];
      const path = m => { ctx.moveTo(m[0] * S - ox, m[1] * S - oy); for (let i = 2; i < m.length; i += 2) ctx.lineTo(m[i] * S - ox, m[i + 1] * S - oy); };

      ctx.fillStyle = COL.land; ctx.fillRect(0, 0, 256, 256);
      const areas = (list, color) => {
        ctx.fillStyle = color; ctx.beginPath();
        for (const a of list) if (hit(a.bb)) { path(a.m); ctx.closePath(); for (const h of a.h) { path(h); ctx.closePath(); } }
        ctx.fill('evenodd');
      };
      if (z >= 11) areas(parks, COL.park);
      areas(water, COL.water);

      let tileBlds = [];
      if (z >= 15) {
        for (let gx = Math.floor(tb[0] * G); gx <= Math.floor(tb[2] * G); gx++)
          for (let gy = Math.floor(tb[1] * G); gy <= Math.floor(tb[3] * G); gy++) { const l = grid.get(gx + ',' + gy); if (l) tileBlds.push(...l); }
        tileBlds = tileBlds.filter(b => hit(b.bb));
        ctx.fillStyle = COL.bld; ctx.strokeStyle = COL.bldEdge; ctx.lineWidth = 1;
        ctx.beginPath();
        for (const b of tileBlds) { path(b.m); ctx.closePath(); }
        ctx.fill(); if (z >= 16) ctx.stroke();
      }

      const zf = Math.pow(2, z - 16);
      ctx.lineCap = ctx.lineJoin = 'round';
      const stroke = (list, c, casing) => {
        const w = Math.max(BASE_W[c] * zf, [1.8, 1.5, 1.2, 1, 0.8][c]);
        if (casing && w < 2.2) return;
        ctx.strokeStyle = casing ? COL.edge[c] : (w < 2.2 && c >= 3 ? COL.edge[c] : COL.fill[c]);
        ctx.lineWidth = casing ? w + 2 : w;
        ctx.beginPath();
        for (const r of list) if (hit(r.bb)) path(r.m);
        ctx.stroke();
      };
      const sets = c => c <= 2 ? [hwyByClass[c], roadsByClass[c]] : [roadsByClass[c]];
      const classes = [4, 3, 2, 1, 0].filter(c => z >= MIN_Z[c]);
      for (const c of classes) for (const s of sets(c)) stroke(s, c, true);
      for (const c of classes) for (const s of sets(c)) stroke(s, c, false);

      // house numbers
      if (z >= 18) {
        ctx.font = '10px Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#6b6457';
        for (const b of tileBlds) {
          if (!b.n) continue;
          const px = b.cx * S - ox, py = b.cy * S - oy;
          if (px > 12 && py > 6 && px < 244 && py < 250) ctx.fillText(b.n, px, py);
        }
      }

      // street names, once per name per tile, only where the whole label fits inside the tile
      ctx.font = '600 11px Arial, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.fillStyle = COL.label;
      const done = new Set(), boxes = [];
      for (const c of [0, 1, 2, 3, 4]) {
        if (z < LABEL_Z[c]) continue;
        for (const r of roadsByClass[c]) {
          if (!r.n || done.has(r.n) || !hit(r.bb)) continue;
          const tw = ctx.measureText(r.n).width;
          // longest piece of this street that lies inside the tile (kept 8px from the edges)
          let best = null;
          for (let i = 0; i + 3 < r.m.length; i += 2) {
            const seg = clip(r.m[i] * S - ox, r.m[i + 1] * S - oy, r.m[i + 2] * S - ox, r.m[i + 3] * S - oy, 8, 248);
            if (seg && (!best || seg[4] > best[4])) best = seg;
          }
          if (!best || best[4] < tw + 10) continue;
          let ang = Math.atan2(best[3] - best[1], best[2] - best[0]);
          if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
          const px = (best[0] + best[2]) / 2, py = (best[1] + best[3]) / 2;
          const hx = Math.abs(Math.cos(ang)) * (tw / 2 + 2) + Math.abs(Math.sin(ang)) * 7;
          const hy = Math.abs(Math.sin(ang)) * (tw / 2 + 2) + Math.abs(Math.cos(ang)) * 7;
          if (px - hx < 0 || px + hx > 256 || py - hy < 0 || py + hy > 256) continue;
          const box = [px - hx, py - hy, px + hx, py + hy];
          if (boxes.some(t => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
          boxes.push(box);
          ctx.save(); ctx.translate(px, py); ctx.rotate(ang);
          ctx.strokeText(r.n, 0, 0); ctx.fillText(r.n, 0, 0);
          ctx.restore(); done.add(r.n);
        }
      }
    }
    return new Layer({ maxZoom: 20, attribution: '&copy; OpenStreetMap contributors (ODbL)' });
  }

  // town and city names as screen labels, so they are never cut off at tile edges
  function labels(map, data) {
    const SHOW = [5, 8, 10, 12];
    const group = L.layerGroup().addTo(map);
    // biggest places first, so when names would overlap the smaller one is left out
    const places = (data.places || []).map(p => ({ ...p, ll: [p.p[0] / 1e5, p.p[1] / 1e5] }))
      .sort((a, b) => a.c - b.c || b.pop - a.pop);
    const SIZE = [16, 13, 12, 11];
    function refresh() {
      group.clearLayers();
      const z = map.getZoom(), b = map.getBounds().pad(0.1), taken = [];
      for (const p of places) {
        if (z < SHOW[p.c] || !b.contains(p.ll)) continue;
        if (p.c === 0 && z >= 13) continue;
        const pt = map.latLngToContainerPoint(p.ll), w = p.n.length * SIZE[p.c] * 0.6 / 2 + 6, h = SIZE[p.c] / 2 + 5;
        const box = [pt.x - w, pt.y - h, pt.x + w, pt.y + h];
        if (taken.some(t => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
        taken.push(box);
        const el = document.createElement('div');
        el.className = 'bj-place bj-place-' + p.c;
        el.textContent = p.n;
        group.addLayer(L.marker(p.ll, { icon: L.divIcon({ className: '', html: el.outerHTML, iconSize: null }), interactive: false, keyboard: false }));
      }
    }
    map.on('zoomend moveend', refresh);
    refresh();
    return { remove() { map.off('zoomend moveend', refresh); group.remove(); } };
  }
  return { layer, labels, colors: COL };
})();
