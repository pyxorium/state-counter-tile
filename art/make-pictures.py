# Makes tile\card.jpg (1200 x 630, the card picture: Colibri crops a wide strip from its middle and a small circle, so
# the number's tile sits in the middle band) and tile\icon.jpg (256 x 256) from the tile itself, served on a local
# port, with the plus pressed a few times. Ran in the chat (Playwright with Chromium); the owner doesn't need to run it.
#   python3 art/make-pictures.py
import functools, http.server, io, threading
from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TILE = ROOT / 'tile'
TYPES = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html'}

class Quiet(http.server.SimpleHTTPRequestHandler):
    def guess_type(self, path): return TYPES.get(Path(path).suffix, 'application/octet-stream')
    def log_message(self, *a): pass

srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(TILE)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{srv.server_address[1]}/'

def shot(page, w, h, taps):
    page.set_viewport_size({'width': w, 'height': h})
    page.goto(url)
    page.wait_for_selector('#dots', state='attached')
    page.emulate_media(reduced_motion='reduce')       # dots drawn at once, no pop
    for _ in range(taps): page.click('#plus')
    page.evaluate('document.activeElement.blur()')
    page.wait_for_timeout(200)
    return Image.open(io.BytesIO(page.screenshot())).convert('RGB')

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page()
    shot(pg, 1200, 630, 12).save(TILE / 'card.jpg', quality=88)
    shot(pg, 512, 512, 7).resize((256, 256), Image.LANCZOS).save(TILE / 'icon.jpg', quality=90)
    b.close()
srv.shutdown()
print('tile/card.jpg, tile/icon.jpg')
