// Stands in for a pack author's storage, so that no test of the Mods tab's packs ever loads the
// real host. Serves a fixed set of files with ETag and single byte ranges,
// and can misbehave on request: break a transfer off, ignore a Range, or trickle.
//
//   import { startHost } from './fake-pack-host.mjs'
//   const host = await startHost({ '/patch-A.mpq': { body: Buffer, etag: 'abc' } })
//   host.url, host.log (every request: { path, range }), host.files (change them mid-test), host.close()
//
// A file is { body: Buffer } or { path: 'C:\\...\\patch-A.mpq' }, plus optionally
//   etag         sent as the ETag (default: "<size>")
//   cutAfter     break the connection after this many bytes of the next transfer, once
//   stallAfter   go silent after this many bytes of the next transfer and keep the connection
//                open, once (0: not even the headers go out)
//   ignoreRange  respond 200 with the whole file even to a Range request
//   bps          bytes per second, to watch a download in the launcher
//
// As a program it serves a pack list's files from local copies, for the run in the real launcher:
//   node scripts/fake-pack-host.mjs <port> <packs.json of the backend> <folder with the archives> [bps]
// Every file of the list is looked up in the folder by its name (its `store` name if it has one) and served under the path of its
// url with the list's own ETag. GET /api/launcher/packs.json is the list with the urls pointing
// here, and every other /api/launcher/ request goes on to the real backend (127.0.0.1:8800), so a
// launcher built with MAIN_VITE_SERVER_URL=http://127.0.0.1:<port>/api/launcher works as usual.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const sizeOf = f => (f.body ? f.body.length : fs.statSync(f.path).size);

export const startHost = async (files, port = 0, fallback) => {
  const log = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const f = files[decodeURIComponent(url.pathname)];
    log.push({ method: req.method, path: url.pathname, range: req.headers.range ?? null });
    if (!f) return fallback ? fallback(req, res) : res.writeHead(404).end();
    if (f.json) {
      const body = JSON.stringify(typeof f.json === 'function' ? f.json() : f.json);
      return res.writeHead(200, { 'content-type': 'application/json' }).end(body);
    }

    const size = sizeOf(f);
    const head = { 'etag': `"${f.etag ?? size}"`, 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' };
    const m = !f.ignoreRange && /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0;
    let end = size - 1;
    if (m) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(Number(m[2]), size - 1);
      if (start > end) return res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
      res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    } else res.writeHead(200, { ...head, 'content-length': size });
    if (req.method === 'HEAD') return res.end();

    const source = f.body
      ? [f.body.subarray(start, end + 1)]
      : fs.createReadStream(f.path, { start, end, highWaterMark: 1 << 20 });
    const cut = f.cutAfter;
    if (cut !== undefined) delete f.cutAfter;
    const stall = f.stallAfter;
    if (stall !== undefined) delete f.stallAfter;
    const limit = cut ?? stall;
    (async () => {
      let sent = 0;
      for await (const chunk of source) {
        for (let o = 0; o < chunk.length; ) {
          let n = Math.min(chunk.length - o, f.bps ? Math.max(1, Math.floor(f.bps / 10)) : chunk.length);
          if (limit !== undefined) n = Math.min(n, limit - sent);
          if (n > 0 && !res.write(chunk.subarray(o, o + n))) await new Promise(r => res.once('drain', r));
          o += n;
          sent += n;
          if (cut !== undefined && sent >= cut) {
            // let the other side take what was sent; a reset right away discards it there
            await new Promise(r => setTimeout(r, 200));
            return res.destroy();
          }
          // nothing more, and no end: the connection stays open until host.close()
          if (stall !== undefined && sent >= stall) return;
          if (f.bps) await new Promise(r => setTimeout(r, 100));
          if (res.destroyed) return;
        }
      }
      res.end();
    })().catch(() => res.destroy());
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    log,
    files,
    close: () => new Promise(resolve => (server.closeAllConnections(), server.close(resolve))),
  };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [port, listSource, dir, bps] = process.argv.slice(2);
  if (!port || !listSource || !dir) {
    console.error('usage: node scripts/fake-pack-host.mjs <port> <packs.json: file or http url> <folder> [bytes per second]');
    process.exit(2);
  }
  const list = /^https?:/.test(listSource)
    ? await (await fetch(listSource)).json()
    : JSON.parse(fs.readFileSync(listSource, 'utf8'));
  const files = {};
  const own = `http://127.0.0.1:${port}`;
  for (const pack of list.packs)
    for (const f of pack.files) {
      // two choices for one place share `name`; in the folder each is kept under its store name
      const local = path.join(dir, f.store ?? f.name);
      const route = new URL(f.url).pathname;
      if (fs.existsSync(local) && fs.statSync(local).size === f.size)
        files[route] = { path: local, etag: f.etag, bps: bps ? Number(bps) : undefined };
      else console.warn(`not served (no copy of the listed size): ${f.store ?? f.name}`);
      f.url = own + route;
    }
  files['/api/launcher/packs.json'] = { json: list };
  const backend = process.env.BACKEND ?? 'http://127.0.0.1:8800';
  const host = await startHost(files, Number(port), (req, res) => {
    if (!req.url.startsWith('/api/launcher/')) return res.writeHead(404).end();
    // the raw url: the version segment of the client files is percent-encoded
    const up = http.request(backend + req.url, { method: req.method, headers: { ...req.headers, host: new URL(backend).host } }, r => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  console.log(`fake pack host on ${host.url}: ${Object.keys(files).length - 1} files, launcher API at /api/launcher (rest from ${backend})`);
}
