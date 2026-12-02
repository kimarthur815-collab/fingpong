#!/usr/bin/env python3
"""올리기 전에 실행: 파일 내용으로 버전값을 만들어 index.html/phone.html의 주소 뒤에 붙임.
GitHub Pages는 파일을 최대 10분 캐시해서, 이렇게 해야 새로 올린 버전이 바로 열린다."""
import hashlib, json, pathlib, re
root = pathlib.Path(__file__).resolve().parent.parent
files = sorted(list((root / 'js').glob('*.js')) + [root / 'css/style.css', root / 'vendor/three.min.js', root / 'vendor/qrcode.js', root / 'vendor/mediapipe/vision_bundle.js'])
h = hashlib.md5()
for f in files: h.update(f.read_bytes())
v = h.hexdigest()[:8]
mods = [f for f in files if f.suffix == '.js']
imap = {'imports': {('./' + str(f.relative_to(root))): ('./' + str(f.relative_to(root)) + '?v=' + v) for f in mods}}
block = '<script type="importmap" id="vmap">' + json.dumps(imap, ensure_ascii=False) + '</script>'
for page, entry in (('index.html', 'js/main.js'), ('phone.html', 'js/phone.js')):
    p = root / page
    s = p.read_text()
    s = re.sub(r'<script type="importmap" id="vmap">.*?</script>\n?', '', s, flags=re.S)
    s = re.sub(r'href="css/style\.css(\?v=\w+)?"', f'href="css/style.css?v={v}"', s)
    s = re.sub(r'<script type="module" src="' + re.escape(entry) + r'(\?v=\w+)?"></script>', block + '\n' + f'<script type="module" src="{entry}?v={v}"></script>', s)
    p.write_text(s)
print('version', v)
