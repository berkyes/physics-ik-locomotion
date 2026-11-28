// Screenshot a page of the running dev server with headless Chrome, in real time, driven over the DevTools protocol.
// (tools/test/headless.sh's --virtual-time-budget no longer runs the page in Chrome 158: it stays on "loading…".)
//
//   node tools/render.mjs <url> <out.png> [WxH] [maxSeconds]
//   node tools/render.mjs "http://localhost:5182/?thumb" thumbnail/ik_bones_thumbnail_1920x1080.png 1920x1080
//
// It waits until "loading…" is gone (and, with ?thumb, until window.__thumbReady says the title font is in), prints
// the page's console errors and exceptions, and writes the PNG. CHROME= overrides the Chrome path.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [url, out, size = '1280x800', maxSecs = '60'] = process.argv.slice(2);
if (!url || !out) { console.log('usage: node tools/render.mjs <url> <out.png> [WxH] [maxSeconds]'); process.exit(1); }
const [W, H] = size.split('x').map(Number);
const PORT = 9333 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ik-render-'));
const chrome = spawn(process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu-sandbox',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  `--window-size=${W},${H}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = (code) => {
  try { ws?.close(); } catch { /* */ }
  chrome.kill();
  // (Chrome may hold its temporary profile a moment longer: retry, and never fail the run over it)
  setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* left in the temp folder */ } process.exit(code); }, 800);
};

// (wait until Chrome lists its page: early answers can be empty or not a list yet)
let page = null;
for (let i = 0; i < 100 && !page; i++) {
  try { const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); page = Array.isArray(tabs) ? tabs.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) : null; } catch { /* not up yet */ }
  if (!page) await sleep(200);
}
if (!page) { console.log('Chrome did not start'); done(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result ?? d); pending.delete(d.id); return; }
  if (d.method === 'Runtime.exceptionThrown') console.log('EXCEPTION', (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 800));
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') console.log('console.error', d.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 400));
};
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
const thumb = /[?&]thumb\b/.test(url), t0 = Date.now();
let ready = false;
while (!ready && Date.now() - t0 < +maxSecs * 1000) {
  await sleep(500);
  const r = await send('Runtime.evaluate', { expression: `!document.getElementById('loading') && (${!thumb} || window.__thumbReady === 'ready')` });
  ready = r.result?.value === true;
}
if (!ready) { console.log(`page not ready after ${maxSecs} s`); done(1); }
await sleep(1500); // (a few frames, so shadows and the follow camera have settled)
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log(`wrote ${out} (${W}x${H}, ready after ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
done(0);
