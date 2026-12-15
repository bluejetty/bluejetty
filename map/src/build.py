"""Build the single-file project map: template + bjmap.js + extracted map data.
usage: python -I build.py <template.html> <bjmap.js> <mapdata.json> <out.html>"""
import sys
tpl, js, data, out = sys.argv[1:5]
html = open(tpl, encoding='utf-8').read()
mapjs = open(js, encoding='utf-8').read()
raw = open(data, encoding='utf-8').read().replace('<', '\\u003c')
a = '<script id="bjmapdata" type="application/json">null</script>'
b = '<script>/*BJMAP*/</script>'
assert html.count(a) == 1 and html.count(b) == 1, 'placeholders missing'
html = html.replace(a, '<script id="bjmapdata" type="application/json">' + raw + '</script>')
html = html.replace(b, '<script>\n' + mapjs.replace('</script', '<\\/script') + '\n</script>')
open(out, 'w', encoding='utf-8').write(html)
print('wrote', out, round(len(html.encode()) / 1e6, 2), 'MB')
