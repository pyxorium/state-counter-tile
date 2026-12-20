"""Rung 2 in a browser: the stand-in host (scripts/host.html) opening .tile files with and without State Counter's
state inside, served by scripts/dev.mjs (the opened tile on its own origin, with Robin's required tile policy as a
header). Run from C:\\thunderbird-cafe\\state-counter-tile:

    python test/browser/check_file.py

Needs Python with Playwright and its Chromium, and Node on the PATH. Uses ports 5330 to 5332. If the samples folder
holds the sample files (node scripts/make-sample.mjs, after publishing), they are opened too. Prints PASS or FAIL per
check and the total."""
import os, subprocess, sys, time, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
TILE_PORT, HOST_PORT, FILE_PORT = 5330, 5331, 5332
TILE, HOST, FILE = (f'http://127.0.0.1:{p}/' for p in (TILE_PORT, HOST_PORT, FILE_PORT))
res = []
def ok(label, cond, extra=''):
    res.append(bool(cond)); print(('PASS ' if cond else 'FAIL ') + label + (f'  ({extra})' if extra else ''), flush=True)

server = subprocess.Popen(['node', str(ROOT / 'scripts' / 'dev.mjs')], cwd=str(ROOT),
    env={**os.environ, 'TILE_PORT': str(TILE_PORT), 'HOST_PORT': str(HOST_PORT), 'FILE_PORT': str(FILE_PORT)},
    stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
for _ in range(50):
    try: urllib.request.urlopen(HOST, timeout=1); break
    except Exception: time.sleep(0.1)

WORDS = {
    'with-state': 'Opened with its saved state.',
    'plain': 'No saved state in this file.',
    'other-tile': "This file's saved state is for a different tile, so it started over.",
    'too-big': "This file's saved state is too large (over 1 MB), so it started over.",
    'not-json': "This file's saved state isn't plain JSON, so it started over.",
    'other-version': "This file's saved state is in a newer format, so it started over.",
}

def tab(pg):
    h = pg.wait_for_selector('#tabSlot iframe', state='attached')
    f = h.content_frame()
    f.wait_for_selector('#plus')
    return f, h.get_attribute('src')
def state(f):
    return f.evaluate("""() => ({ count: document.body.dataset.count, picked: document.body.dataset.picked,
      line: document.getElementById('picked').textContent,
      lineShown: (() => { const r = document.getElementById('picked').getBoundingClientRect(); return r.width * r.height > 0; })() })""")
def note(pg): return pg.eval_on_selector('#tabNote', 'e => e.textContent')
def open_made(pg, kind):
    pg.select_option('#made', kind)
    pg.click('#openMade')
    pg.wait_for_timeout(600)

try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 1300, 'height': 950})
        errors, outside, policy = [], [], []
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('console', lambda m: (policy if ('Content Security Policy' in m.text or 'Refused' in m.text) else errors if m.type == 'error' else []).append(m.text))
        pg.on('request', lambda r: outside.append(r.url) if not r.url.startswith((TILE, HOST, FILE, 'data:', 'blob:', 'about:')) else None)
        pg.goto(HOST)
        pg.wait_for_selector('#postSlot iframe')
        pg.wait_for_timeout(400)

        # ---- a file with state: the count where it was left off, on the file's own origin ----
        open_made(pg, 'with-state')
        f, src = tab(pg)
        s = state(f)
        ok('with state: the count is 42', s['count'] == '42', str(s))
        ok('with state: "picked up where you left off" shows', s['picked'] == 'yes' and s['lineShown'] and s['line'] == 'picked up where you left off', str(s))
        ok("with state: the tile runs from the file, on the file server's origin", src.startswith(FILE), src)
        ok('with state: the note names the file and says it opened with its saved state', note(pg) == 'From the file “state-counter-with-state.tile”: ' + WORDS['with-state'], note(pg))
        ok('with state: the log names the state and where the file came from', 'state ok' in pg.eval_on_selector('#log', 'e => e.textContent'))
        f.click('#plus'); f.click('#plus')
        ok('with state: taps go on from 42', state(f)['count'] == '44')

        # ---- the ways a file opens fresh ----
        for kind in ['plain', 'other-tile', 'too-big', 'not-json', 'other-version']:
            open_made(pg, kind)
            f, src = tab(pg)
            s = state(f)
            ok(f'{kind}: opens fresh at 0, no "picked up" line', s['count'] == '0' and s['picked'] == 'no' and not s['lineShown'], str(s))
            ok(f'{kind}: the note says why', note(pg).endswith(WORDS[kind]), note(pg))

        # ---- the same file again: handed in again, as a new opening ----
        open_made(pg, 'with-state')
        f, _ = tab(pg)
        ok('opened again: back to 42 (a new opening hands the state again)', state(f)['count'] == '42')

        # ---- a damaged file: refused, the tab left as it was ----
        open_made(pg, 'damaged')
        f, _ = tab(pg)
        ok('damaged: refused with the reason', note(pg).startswith('Couldn’t open') and 'changed or damaged' in note(pg), note(pg))
        ok('damaged: the tab still shows the tile it had', state(f)['count'] == '42')

        # ---- the file picker, and a dropped file ----
        tmp = Path(tempfile.mkdtemp())
        data = urllib.request.urlopen(HOST + 'made/with-state.tile').read()
        (tmp / 'counter-42.tile').write_bytes(data)
        open_made(pg, 'plain')
        pg.set_input_files('#filePicker', str(tmp / 'counter-42.tile'))
        pg.wait_for_timeout(700)
        f, _ = tab(pg)
        ok('the file picker: opens the file at 42, the note names it', state(f)['count'] == '42' and '“counter-42.tile”' in note(pg), note(pg))
        open_made(pg, 'plain')
        pg.evaluate("""async (bytes) => {
            const dt = new DataTransfer();
            dt.items.add(new File([new Uint8Array(bytes)], 'dropped.tile'));
            const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
            document.body.dispatchEvent(ev);
        }""", list(data))
        pg.wait_for_timeout(700)
        f, _ = tab(pg)
        ok('a dropped file: opens at 42', state(f)['count'] == '42' and '“dropped.tile”' in note(pg), note(pg))
        junk = tmp / 'notes.txt'; junk.write_text('hello')
        pg.set_input_files('#filePicker', str(junk))
        pg.wait_for_timeout(500)
        ok('a file that is not a tile: refused, said plainly', note(pg) == 'Couldn’t open “notes.txt”: This isn\'t a tile file (or it\'s cut short).', note(pg))

        # ---- the download link gives the same file ----
        pg.select_option('#made', 'other-tile')
        ok('the download link follows the choice', pg.get_attribute('#madeLink', 'href') == '/made/other-tile.tile')

        # ---- the samples, if made ----
        for name, want in [('state-counter-42.tile', '42'), ('state-counter.tile', '0')]:
            sample = ROOT / 'samples' / name
            if not sample.exists():
                print(f'(samples\\{name} not made yet: skipped)')
                continue
            pg.set_input_files('#filePicker', str(sample))
            pg.wait_for_timeout(700)
            f, _ = tab(pg)
            ok(f'samples\\{name}: opens at {want}', state(f)['count'] == want, note(pg))

        # ---- rung 1 still works beside it ----
        post = pg.wait_for_selector('#postSlot iframe').content_frame()
        post.wait_for_selector('#plus'); post.click('#plus'); post.click('#plus'); post.click('#plus')
        pg.select_option('#mode', 'ok'); pg.set_checked('#nohello', False)
        pg.click('#move'); pg.wait_for_timeout(400)
        f, src = tab(pg)
        ok('rung 1: a move from the post still carries the count (3), from the tile server', state(f)['count'] == '3' and src.startswith(TILE), src)

        ok('no errors on the pages', not errors, '; '.join(errors[:3]))
        ok("no refusals under Robin's required tile policy (sent as a header) and the tile's own", not policy, '; '.join(policy[:3]))
        ok('nothing asked for outside the tile, the file and the host', not outside, '; '.join(outside[:3]))
        b.close()
finally:
    server.terminate()

print(f'{sum(res)} of {len(res)} passed')
sys.exit(0 if all(res) else 1)
