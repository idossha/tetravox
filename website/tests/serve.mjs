/* global process, console, URL */
/**
 * A static server that behaves like GitHub Pages for a project site, so the checks see what a visitor
 * sees once the site is published: everything lives under the base path and nothing outside it exists
 * (the failure this catches is a page that asks for `/shots/...` instead of `/tetravox/shots/...`,
 * which works in dev and 404s in production). `x` resolves to `x`, `x.html` or `x/index.html`,
 * Range requests are honoured (video seeks, partial downloads), and the MIME types and the caching time
 * are the host's.
 *
 * `node tests/serve.mjs <dist> <port> [base]` serves; `serve()` is imported by the weight check, which
 * reads `log` to count every byte sent, the engine's worker downloads included.
 */
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.gz': 'application/gzip',
  '.gii': 'application/octet-stream',
  '.trx': 'application/octet-stream',
};

const fileAt = (p) => {
  try {
    return statSync(p).isFile() ? p : null;
  } catch {
    return null;
  }
};

/** Start serving `root` at `base`; `log` gets `{ path, status, bytes }` for every response sent. */
export function serve(root, { port = 0, base = '/tetravox/' } = {}) {
  const log = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const send = (status, headers, file, range) => {
      const bytes = range ? range[1] - range[0] + 1 : file ? statSync(file).size : 0;
      log.push({ path, status, bytes });
      res.writeHead(status, { ...headers, 'content-length': bytes });
      if (req.method === 'HEAD' || !file) return res.end();
      createReadStream(file, range ? { start: range[0], end: range[1] } : {}).pipe(res);
    };
    if (path === base.slice(0, -1)) return send(301, { location: base });
    if (!path.startsWith(base)) return send(404, {});
    const rel = normalize(path.slice(base.length)).replace(/^(\.\.[/\\])+/, '');
    const file =
      fileAt(join(root, rel)) ??
      fileAt(join(root, `${rel}.html`)) ??
      fileAt(join(root, rel, 'index.html'));
    if (!file) {
      const notFound = fileAt(join(root, '404.html'));
      return send(404, { 'content-type': TYPES['.html'] }, notFound);
    }
    const headers = {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'accept-ranges': 'bytes',
      // The host's own. Without it every scene worker downloads the engine again, as no visitor's does.
      'cache-control': 'max-age=600',
    };
    const size = statSync(file).size;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start > end || start >= size) {
        return send(416, { 'content-range': `bytes */${size}` });
      }
      return send(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}` }, file, [
        start,
        end,
      ]);
    }
    send(200, headers, file);
  });
  return new Promise((done) =>
    server.listen(port, '127.0.0.1', () => done({ server, log, port: server.address().port }))
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [root, port, base] = process.argv.slice(2);
  const { port: bound } = await serve(root, { port: Number(port), base });
  console.log(`serving ${root} at http://127.0.0.1:${bound}${base ?? '/tetravox/'}`);
}
