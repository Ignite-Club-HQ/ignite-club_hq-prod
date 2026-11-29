"""Synthetic-only, network-isolated Chromium reproduction. No app session used."""
import argparse
import asyncio
import gzip
import hashlib
import json
from pathlib import Path
from urllib.parse import urlparse

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent
PREFIX = "/__synthetic_openmls__/"
START = "http://localhost:8080" + PREFIX
HTML = """<!doctype html><html lang="en"><meta charset="utf-8">
<title>Synthetic OpenMLS checkpoint</title><body>
<h1>Synthetic OpenMLS checkpoint</h1><p>Isolated test — no live accounts or canisters.</p>
<pre id="result">Running…</pre><script type="module">
import { runCheckpoint } from './probe.mjs';
try {
  window.checkpointResult = await runCheckpoint();
  document.getElementById('result').textContent = JSON.stringify(window.checkpointResult, null, 2);
} catch (error) {
  window.checkpointError = String(error) + String(error.stack);
  document.getElementById('result').textContent = window.checkpointError;
}
</script></body></html>"""


async def run(output: Path):
    screenshots = Path("/tmp/browser/openmls-checkpoint")
    screenshots.mkdir(parents=True, exist_ok=True)
    served = []
    blocked = []
    errors = []
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(headless=True)
        context = await browser.new_context()

        async def serve(route):
            url = urlparse(route.request.url)
            if url.scheme != "http" or url.netloc != "localhost:8080" or not url.path.startswith(PREFIX):
                blocked.append(url.path)
                await route.abort()
                return
            path = url.path[len(PREFIX):]
            if path == "":
                served.append("synthetic HTML")
                await route.fulfill(status=200, content_type="text/html", body=HTML)
                return
            allowed = path in {"probe.mjs", "recovery.mjs"} or path in {
                "pkg/ignite_synthetic_openmls_checkpoint.js",
                "pkg/ignite_synthetic_openmls_checkpoint_bg.wasm",
                "pkg/ignite_synthetic_openmls_checkpoint_bg.js",
            }
            file = ROOT / path
            if not allowed or not file.is_file():
                blocked.append(url.path)
                await route.abort()
                return
            served.append(path)
            await route.fulfill(status=200,
                content_type="application/wasm" if path.endswith(".wasm") else "text/javascript",
                body=file.read_bytes())

        await context.route("**/*", serve)
        page = await context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        await page.goto(START, wait_until="domcontentloaded")
        await page.wait_for_function("window.checkpointResult || window.checkpointError", timeout=60000)
        await page.screenshot(path=str(screenshots / "result.png"))
        failure = await page.evaluate("window.checkpointError || null")
        if failure:
            raise RuntimeError(failure)
        result = await page.evaluate("window.checkpointResult")
        assert not errors, errors
        assert not blocked, blocked
        assert all(path == "synthetic HTML" or path.endswith((".js", ".mjs", ".wasm")) for path in served)
        wasm = (ROOT / "pkg/ignite_synthetic_openmls_checkpoint_bg.wasm").read_bytes()
        result.update({"browser": browser.version, "servedAssets": served,
            "blockedRequests": len(blocked), "pageErrors": errors,
            "wasmBytes": len(wasm), "wasmGzipBytes": len(gzip.compress(wasm)),
            "wasmSha256": hashlib.sha256(wasm).hexdigest(),
            "sourceSha256": hashlib.sha256((ROOT / "src/lib.rs").read_bytes()).hexdigest(),
            "lockSha256": hashlib.sha256((ROOT / "Cargo.lock").read_bytes()).hexdigest()})
        output.write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result, indent=2))
        await browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=Path("/tmp/browser/openmls-checkpoint/result.json"))
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    asyncio.run(run(args.output))