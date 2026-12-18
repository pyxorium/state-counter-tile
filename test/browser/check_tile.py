"""State Counter in a browser: the tile alone and inside the stand-in host (scripts/host.html), served by
scripts/dev.mjs with Robin's required tile policy as a header. Run from C:\\thunderbird-cafe\\state-counter-tile:

    python test/browser/check_tile.py

Needs Python with Playwright and its Chromium (pip install playwright, then python -m playwright install chromium),
and Node on the PATH. Prints PASS or FAIL per check and the total."""
import os, subprocess, sys, time, json, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
TILE_PORT, HOST_PORT = int(os.environ.get('TILE_PORT', 5320)), int(os.environ.get('HOST_PORT', 5321))
TILE, HOST = f'http://127.0.0.1:{TILE_PORT}/', f'http://127.0.0.1:{HOST_PORT}/'
DOWN = 'tiles-protocol-down-state-payload'
res = []
def ok(label, cond, extra=''):
    res.append(bool(cond)); print(('PASS ' if cond else 'FAIL ') + label + (f'  ({extra})' if extra else ''), flush=True)

server = subprocess.Popen(['node', str(ROOT / 'scripts' / 'dev.mjs')], cwd=str(ROOT),
    env={**os.environ, 'TILE_PORT': str(TILE_PORT), 'HOST_PORT': str(HOST_PORT)}, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
for _ in range(50):
    try: urllib.request.urlopen(HOST, timeout=1); break
    except Exception: time.sleep(0.1)

def frame_of(pg, which):
    """The tile frame in the host's post or tab slot."""
    h = pg.wait_for_selector(f'#{which}Slot iframe', state='attached')
    f = h.content_frame()
    f.wait_for_selector('#plus')
    return f
def state(f):
    return f.evaluate("""() => ({ count: document.body.dataset.count, picked: document.body.dataset.picked,
      line: (() => { const r = document.getElementById('picked').getBoundingClientRect(); return r.width * r.height; })(),
      lineShown: getComputedStyle(document.getElementById('picked')).display !== 'none',
      dots: document.querySelectorAll('#dots .dot').length, hearts: Number(document.body.dataset.hearts),
      number: document.getElementById('number').textContent })""")
def tap(f, n):
    for _ in range(n): f.click('#plus')
def settle(pg, ms=150): pg.wait_for_timeout(ms)
def log(pg): return pg.inner_text('#log')
def move(pg, mode='ok', nohello=False):
    pg.select_option('#mode', mode)
    pg.set_checked('#nohello', nohello)
    pg.click('#move'); pg.wait_for_timeout(1300 if mode == 'silent' else 300)

try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 1200, 'height': 900})
        errors, outside, policy = [], [], []
        def watch(pg):
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: (policy if ('Content Security Policy' in m.text or 'Refused' in m.text) else errors if m.type == 'error' else []).append(m.text))
            pg.on('request', lambda r: outside.append(r.url) if not r.url.startswith((TILE, HOST, 'data:', 'blob:', 'about:')) else None)
        # ---- the tile alone: no host, a plain counter ----
        pg = ctx.new_page(); watch(pg)
        pg.add_init_script("window.__posted = []; const _pm = window.postMessage.bind(window); window.postMessage = (m, o) => { window.__posted.push(m); return _pm(m, o); };")
        pg.set_viewport_size({'width': 480, 'height': 600})
        pg.goto(TILE); pg.wait_for_selector('#plus')
        s = state(pg)
        ok('alone: starts at 0, no "picked up" line, and the line takes no room', s['count'] == '0' and s['picked'] == 'no' and s['line'] == 0 and not s['lineShown'], str(s))
        tap(pg, 3); settle(pg)
        s = state(pg)
        ok('alone: three taps make 3, with three dots', s['count'] == '3' and s['number'] == '3' and s['dots'] == 3, str(s))
        ok('alone: no hello sent when there is no host', pg.evaluate('window.__posted.length') == 0)
        ok('alone: the plus says what it does', pg.get_attribute('#plus', 'aria-label') == 'Add one (now 3)')
        # reduced motion: a new dot appears without the pop
        def new_anim(page):
            tap(page, 1); settle(page, 30)
            return page.evaluate("getComputedStyle(document.querySelector('#dots .dot:last-child')).animationName")
        ok('a new dot pops in normally', new_anim(pg) == 'pop')
        pg.emulate_media(reduced_motion='reduce')
        ok('reduced motion: a new dot just appears', new_anim(pg) == 'none')
        pg.emulate_media(reduced_motion='no-preference')
        pg.close()

        # ---- inside the stand-in host ----
        pg = ctx.new_page(); watch(pg)
        pg.goto(HOST)
        post = frame_of(pg, 'post'); settle(pg, 300)
        L = log(pg)
        ok('the post says hello on start: { type: "hello", version: 1 }', 'post → host: {"type":"hello","version":1}' in L, L)
        ok('the host answers the hello with start null', 'host → post: {"type":"start","data":null}' in L)
        s = state(post)
        ok('start null: a fresh counter, no line', s['count'] == '0' and s['picked'] == 'no' and s['line'] == 0, str(s))
        tap(post, 4); settle(pg)
        move(pg)
        L = log(pg)
        ok('the move asks for the state and gets it with the same id', '"type":"save","id":"s1"' in L and 'post → host: {"type":"state","id":"s1","data":{"v":1,"count":4}}' in L, L[-400:])
        ok('the post stops once its state has moved (SS2)', pg.query_selector('#postSlot iframe') is None and 'Stopped' in pg.inner_text('#postSlot'))
        tab = frame_of(pg, 'tab'); settle(pg, 300)
        s = state(tab)
        ok('the new tab picks up the count, with the line under the number', s['count'] == '4' and s['picked'] == 'yes' and s['line'] > 0 and s['dots'] == 4, str(s))
        ok('the new tab got start with the data, answering its hello (SS11)', 'host → tab: {"type":"start","data":{"v":1,"count":4}}' in log(pg))
        ok("the new tab's note: progress isn't saved on close (SS4)", "isn’t saved" in pg.inner_text('#tabNote'))
        tap(tab, 2); settle(pg)
        s = state(tab)
        ok('carrying on in the new tab: 6, the line stays', s['count'] == '6' and s['picked'] == 'yes' and s['dots'] == 6, str(s))
        # a second start (a host repeating itself, or someone else) changes nothing
        pg.evaluate("""() => window.__host.frames.tab.frame.contentWindow.postMessage({ action: '%s', payload: { type: 'start', data: { v: 1, count: 50 } } }, '*')""" % DOWN)
        settle(pg)
        ok('a later start is ignored: the count stays 6', state(tab)['count'] == '6')
        # only the frame's parent speaks for the host
        pg.evaluate("""() => { const f = document.createElement('iframe'); f.id = 'stranger'; document.body.append(f);
          f.contentWindow.eval("parent.__host.frames.tab.frame.contentWindow.postMessage({ action: '%s', payload: { type: 'save', id: 'stolen' } }, '*')"); }""" % DOWN)
        settle(pg)
        ok("a save request from another frame isn't answered", '"id":"stolen"' not in log(pg))

        # ---- the ways a move fails (SS7): the post keeps playing, the new tab starts over ----
        for mode, nohello, label in [('silent', False, 'no answer in time'), ('big', False, 'an answer over the limit'),
                                     ('notjson', False, 'an answer that is not JSON'), ('ok', True, 'a tile that never says hello')]:
            pg.set_checked('#nohello', nohello)          # read when the post starts
            pg.click('#playPost'); post = frame_of(pg, 'post'); settle(pg, 300)
            tap(post, 3); settle(pg)
            move(pg, mode, nohello)
            tab = frame_of(pg, 'tab'); settle(pg, 300)
            s, sp = state(tab), state(post)
            ok(f'{label}: the post keeps playing with its count; the new tab starts at 0 without the line, "this tile started over"',
               sp['count'] == '3' and s['count'] == '0' and s['picked'] == 'no' and s['line'] == 0 and pg.inner_text('#tabNote') == 'this tile started over',
               f'post {sp["count"]}, tab {s}')
        pg.set_checked('#nohello', False); pg.select_option('#mode', 'ok')

        # ---- untrusted data handed in: anything but { v: 1, count } counts as zero ----
        for value, want, picked in [('{"v":1,"count":7}', '7', 'yes'), ('{"v":1,"count":"7"}', '0', 'no'), ('{"v":1,"count":-3}', '0', 'no'),
                                    ('{"v":1,"count":2.5}', '0', 'no'), ('{"v":1,"count":1000000000000}', '0', 'no'), ('{"v":2,"count":7}', '0', 'no'),
                                    ('{"count":7}', '0', 'no'), ('[1,2,3]', '0', 'no'), ('"7"', '0', 'no'), ('null', '0', 'no')]:
            pg.select_option('#bad', value); pg.click('#withData')
            tab = frame_of(pg, 'tab'); settle(pg, 300)
            s = state(tab)
            ok(f'handed {value}: count {want}, line {"shown" if picked == "yes" else "hidden"}', s['count'] == want and s['picked'] == picked and (s['line'] > 0) == (picked == 'yes'), str(s))
        pg.close()

        # ---- the look at every frame shape ----
        def opened_with(count, w, h):
            page = ctx.new_page(); watch(page)
            page.set_viewport_size({'width': w, 'height': h})
            page.goto(HOST); frame_of(page, 'post')
            # the new tab's slot sized like the frame, opened with the count handed in
            page.evaluate("""([w, h, n]) => { const s = document.getElementById('tabSlot'); s.style.width = `${w}px`; s.style.height = `${h}px`;
              const o = document.createElement('option'); o.value = JSON.stringify({ v: 1, count: n }); o.textContent = 'from the check';
              document.getElementById('bad').append(o); document.getElementById('bad').value = o.value; }""", [w, h, count])
            page.click('#withData')
            tab = frame_of(page, 'tab'); settle(page, 400)
            return page, tab
        for (w, h, name) in [(360, 540, 'phone'), (640, 360, 'wide'), (420, 420, 'square'), (480, 270, 'smallest (480 × 270)'), (960, 540, 'desktop')]:
            page, tab = opened_with(40, w, h)
            g = tab.evaluate("""() => { const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
              const dots = [...document.querySelectorAll('#dots .dot .fill')].map((c) => { const b = c.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; });
              return { plate: r('plate'), plus: r('plus'), dots, w: innerWidth, h: innerHeight, hearts: Number(document.body.dataset.hearts) }; }""")
            inside = lambda bx: bx[0] >= 0 and bx[1] >= 0 and bx[2] <= g['w'] and bx[3] <= g['h']
            meets = lambda a, c: a[0] < c[2] and c[0] < a[2] and a[1] < c[3] and c[1] < a[3]
            ok(f'{name}: the number tile and the plus fit and don\'t overlap', inside(g['plate']) and inside(g['plus']) and not meets(g['plate'], g['plus']), json.dumps({k: g[k] for k in ('plate', 'plus', 'w', 'h')}))
            ok(f'{name}: the dots stay in the frame and off the tile and the plus', g['dots'] and all(inside(d) and not meets(d, g['plate']) and not meets(d, g['plus']) for d in g['dots']),
               f'{len(g["dots"])} dots of {g["hearts"]} hearts')
            ok(f'{name}: a dot for each of the 40 (or every heart there is room for)', len(g['dots']) == min(40, g['hearts']))
            if name == 'phone':
                page.screenshot(path=str(Path(os.environ.get('SHOTS', '/tmp')) / 'state-counter-phone.png'))
            page.close()
        # a big count fits on the tile
        page, tab = opened_with(1000000000, 360, 540)
        fit = tab.evaluate("""() => { const n = document.getElementById('number'), p = document.getElementById('plate'); const a = n.getBoundingClientRect(), b = p.getBoundingClientRect();
          return { text: n.textContent, inside: a.left >= b.left && a.right <= b.right, dots: document.querySelectorAll('#dots .dot').length, hearts: Number(document.body.dataset.hearts) }; }""")
        ok('the largest count (1,000,000,000) fits on the tile; every heart filled', fit['text'] == '1,000,000,000' and fit['inside'] and fit['dots'] == fit['hearts'], str(fit))
        tap(tab, 1); settle(page)
        ok('and it stops there', state(tab)['count'] == '1000000000')
        page.close()
        # resizing redraws the lattice and keeps the dots
        page, tab = opened_with(12, 360, 540)
        page.evaluate("() => { const s = document.getElementById('tabSlot'); s.style.width = '640px'; s.style.height = '360px'; }")
        page.wait_for_timeout(400)
        ok('resizing the frame keeps the count and its dots', state(tab)['dots'] == 12 and state(tab)['count'] == '12')
        page.close()

        ok("no errors on the tile's pages", not errors, '; '.join(errors[:3]))
        ok("no refusals under Robin's required tile policy (sent as a header) and the tile's own", not policy, '; '.join(policy[:3]))
        ok('nothing asked for outside the tile and the host', not outside, ', '.join(outside[:3]))
        b.close()
finally:
    server.terminate()
print(f'{sum(res)} of {len(res)} passed')
sys.exit(0 if all(res) else 1)
