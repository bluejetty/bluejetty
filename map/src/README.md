# Project map — how map/index.html is built

`map/index.html` is generated. Do not hand-edit it: change the sources here and rebuild.

- `template.html` — the app (project list, pins, photos/PDFs, Open/Save file, New file, Categories).
- `bjmap.js` — draws the offline Bluejetty base map from built-in OpenStreetMap data (reusable).
- `extract.py` — turns a Geofabrik `saskatchewan-latest.osm.pbf` into the map data JSON
  (Saskatoon-area streets, buildings with house numbers, addresses for offline Find; province highways, lakes, towns).
- `build.py` — template + bjmap.js + data JSON -> one self-contained `index.html`.

Rebuild:

    python -m venv osmenv && osmenv/bin/pip install osmium
    osmenv/bin/python -I extract.py saskatchewan-latest.osm.pbf sk-map.json
    python -I build.py template.html bjmap.js sk-map.json ../index.html

Map data © OpenStreetMap contributors, ODbL. The page holds no project data: a user's projects,
photos and PDFs live in their own PROJECTS.zip (Open file / Save file) and their own browser.
