"""Bounded offline WASM + ciphertext-fixture + sealed IndexedDB verification.

Run after the locked wasm-pack build. This never signs in or contacts DEV.
"""
import asyncio
import functools
import http.server
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
from playwright.async_api import async_playwright

SOURCE = Path(__file__).resolve().parent
PROJECT = SOURCE.parent.parent
OUTPUT = Path('/tmp/browser/private-chat-worker')


async def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='private-chat-worker-') as folder:
        stage = Path(folder)
        subprocess.run(['bun', 'build', str(SOURCE / 'verification-entry.ts'), '--target=browser',
                        '--outfile=' + str(stage / 'verification.js')], cwd=PROJECT, check=True,
                       stdout=subprocess.DEVNULL)
        shutil.copy(SOURCE / 'browser-check.mjs', stage / 'browser-check.mjs')
        shutil.copy(SOURCE / 'browser-setup-check.mjs', stage / 'browser-setup-check.mjs')
        shutil.copy(SOURCE / 'browser-vault-check.mjs', stage / 'browser-vault-check.mjs')
        (stage / 'private-chat-mls').mkdir()
        shutil.copy(SOURCE / 'worker.mjs', stage / 'private-chat-mls' / 'worker.mjs')
        shutil.copytree(SOURCE / 'pkg', stage / 'private-chat-mls' / 'pkg')
        shutil.copytree(SOURCE.parent / 'public' / 'wasm', stage / 'wasm')
        (stage / 'index.html').write_text('''<!doctype html><title>Offline private-chat worker verification</title>
<main><h1>Offline private-chat worker verification</h1><pre id="result">Checking…</pre></main>
<script type="module">import { verify } from './browser-check.mjs';
window.check = verify().then(result => { document.querySelector('#result').textContent = JSON.stringify(result, null, 2); return result; });</script>''')
        class QuietHandler(http.server.SimpleHTTPRequestHandler):
            def end_headers(self):
                if self.path.split('?')[0] == '/private-chat-mls/worker.mjs':
                    self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'")
                super().end_headers()

            def log_message(self, *args):
                pass
        handler = functools.partial(QuietHandler, directory=str(stage))
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        origin = f'http://127.0.0.1:{server.server_port}'
        try:
            async with async_playwright() as p:
                browser = await p.chromium.launch(headless=True)
                phone = '--phone' in sys.argv
                context = await browser.new_context(**({'viewport': {'width': 411, 'height': 850},
                    'is_mobile': True, 'has_touch': True} if phone else {}))
                unexpected = []
                async def guard(route):
                    if not route.request.url.startswith(origin + '/'):
                        unexpected.append('external request refused')
                        await route.abort()
                    else:
                        await route.continue_()
                await context.route('**/*', guard)
                page = await context.new_page()
                errors = []
                page.on('console', lambda message: print('offline browser:', message.text))
                page.on('pageerror', lambda e: errors.append(str(e)))
                await page.goto(origin, wait_until='domcontentloaded')
                result = await asyncio.wait_for(page.evaluate('() => window.check'), timeout=120)
                assert result['passed'] == 13, result
                assert not unexpected, unexpected
                assert not errors, errors
                result['browserProfile'] = 'phone-emulation' if phone else 'desktop'
                await page.get_by_role('main').screenshot(path=str(OUTPUT / 'verified.png'))
                (OUTPUT / 'result.json').write_text(json.dumps(result, indent=2) + '\n')
                print(json.dumps(result, indent=2))
                await browser.close()
        finally:
            server.shutdown()
            server.server_close()


asyncio.run(main())