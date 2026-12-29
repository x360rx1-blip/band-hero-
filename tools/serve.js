#!/usr/bin/env node
/* ============================================================================
 * band hero — tools/serve.js
 * Zero-dependency static server for the folder that contains index.html.
 * Used by start-windows.bat when Python is missing, and by start.sh when
 * python3 is unavailable. Keeps the game on http:// so Web Audio can fetch the
 * built-in recordings (file:// blocks those requests in most browsers).
 *
 *   node tools/serve.js [port]
 * ==========================================================================*/

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HOST = '127.0.0.1';
const PORT = Number(process.argv[2] || process.env.PORT || 8080);
const HAS_GAME = fs.existsSync(path.join(ROOT, 'index.html')) && fs.existsSync(path.join(ROOT, 'js', 'songs.js'));

const WRONG_FOLDER_PAGE = '<!doctype html><meta charset="utf-8"><title>BAND HERO — wrong folder</title>' +
  '<body style="font:16px/1.5 system-ui,sans-serif;background:#0c0b11;color:#d9ff43;padding:40px;max-width:720px">' +
  '<h1>index.html не найден</h1>' +
  '<p>Сервер запущен из папки, где нет самой игры: <code>' + ROOT + '</code></p>' +
  '<p>Скачайте ZIP всего репозитория, распакуйте <b>все</b> файлы и запустите сервер ' +
  '(start-windows.bat, start.sh или <code>node tools/serve.js</code>) уже внутри распакованной папки.</p>' +
  '</body>';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8'
};

function resolveFile(urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch (e) {
    return null;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  const file = path.join(ROOT, path.normalize(pathname));
  // Never serve anything outside the game folder.
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return null;
  return file;
}

const server = http.createServer((req, res) => {
  if (!HAS_GAME) {
    // The launcher was copied out of the game folder, so say that instead of
    // showing an empty directory or a bare 404.
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : WRONG_FOLDER_PAGE);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }
  const file = resolveFile(req.url || '/');
  if (!file) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  fs.stat(file, (error, stat) => {
    if (error || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found: ' + file.slice(ROOT.length));
      return;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file)
      .on('error', () => { try { res.destroy(); } catch (e) { /* already gone */ } })
      .pipe(res);
  });
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error('Port ' + PORT + ' is already in use. Close the other server or run: node tools/serve.js 8081');
  } else {
    console.error(error.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const url = 'http://' + HOST + ':' + PORT + '/';
  if (!HAS_GAME) {
    console.error('index.html is not next to the tools folder: ' + ROOT);
    console.error('Extract the whole repository and start the server from the game folder.');
    return;
  }
  console.log('BAND HERO is running at ' + url);
  console.log('Keep this window open while you play. Press Ctrl+C to stop.');
});
