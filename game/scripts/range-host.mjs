import { createReadStream, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { packLayout } from './public-packs.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.bin': 'application/octet-stream',
  '.pack': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const SLOW_CHUNK_MS = 50;
const CUT_BYTES = 360;

function rangeOf(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (match[1] === '' && match[2] === '')) return null;
  if (match[1] === '') return { start: Math.max(0, size - Number(match[2])), end: size - 1 };
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return { start, end };
}

function filePath(dir, urlPath) {
  const clean = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  let full = path.join(dir, clean);
  try {
    if (statSync(full).isDirectory()) full = path.join(full, 'index.html');
    statSync(full);
    return full;
  } catch {
    return null;
  }
}

async function sendBody(response, stream, bytes, { slowBytesPerSecond, cutAfter }) {
  const limit = cutAfter ?? bytes;
  const chunk = slowBytesPerSecond ? Math.max(1, Math.round((slowBytesPerSecond * SLOW_CHUNK_MS) / 1000)) : 0;
  let sent = 0;
  for await (const part of stream) {
    let offset = 0;
    while (offset < part.length && sent < limit) {
      const step = Math.min(chunk || part.length, part.length - offset, limit - sent);
      if (!response.write(part.subarray(offset, offset + step))) await new Promise((resolve) => response.once('drain', resolve));
      offset += step;
      sent += step;
      if (chunk) await new Promise((resolve) => setTimeout(resolve, SLOW_CHUNK_MS));
      if (response.destroyed) return sent;
    }
    if (sent >= limit) break;
  }
  if (cutAfter !== undefined) response.destroy();
  else response.end();
  return sent;
}

export async function startRangeHost(dir, options = {}) {
  const { slowBytesPerSecond = 0, cutFirst = [], ifRangeWhole = false } = options;
  const requests = [];
  const cutDone = new Set();
  const layout = cutFirst.length ? packLayout('public') : {};
  const cutRangeOf = (file) => {
    const slice = layout[file];
    if (!slice) throw new Error(`cutFirst names ${file}, which no pack holds`);
    return `bytes=${slice.offset}-${slice.offset + slice.length - 1}`;
  };
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://host');
    const full = filePath(dir, url.pathname);
    const entry = { path: url.pathname + url.search, range: request.headers.range ?? null, ifRange: request.headers['if-range'] ?? null, status: 0, sent: 0 };
    requests.push(entry);
    if (!full) {
      entry.status = 404;
      response.writeHead(404).end();
      return;
    }
    const stat = statSync(full);
    const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const headers = {
      'Content-Type': MIME[path.extname(full)] ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Last-Modified': stat.mtime.toUTCString(),
    };
    const isPack = full.endsWith('.pack');
    const slow = isPack ? { slowBytesPerSecond } : {};
    const range = request.headers.range && !(ifRangeWhole && request.headers['if-range']) ? rangeOf(request.headers.range, stat.size) : null;
    if (request.headers.range && !range && !(ifRangeWhole && request.headers['if-range'])) {
      entry.status = 416;
      response.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` }).end();
      return;
    }
    if (!range) {
      entry.status = 200;
      response.writeHead(200, { ...headers, 'Content-Length': stat.size });
      entry.sent = await sendBody(response, createReadStream(full), stat.size, slow);
      return;
    }
    const length = range.end - range.start + 1;
    const cutKey = cutFirst.find((file) => !cutDone.has(file) && isPack && length > CUT_BYTES && request.headers.range === cutRangeOf(file));
    if (cutKey) cutDone.add(cutKey);
    entry.status = 206;
    const served = cutKey ? { start: range.start, end: range.start + CUT_BYTES - 1 } : range;
    response.writeHead(206, { ...headers, 'Content-Range': `bytes ${served.start}-${served.end}/${stat.size}`, 'Content-Length': served.end - served.start + 1 });
    entry.sent = await sendBody(response, createReadStream(full, served), served.end - served.start + 1, slow);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    stop: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
