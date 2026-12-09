const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { AppError } = require('./errors');
const { SECURITY_HEADERS } = require('../middleware/security');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

const COMPRESSIBLE_RE = /application\/json|application\/javascript|text\/html|text\/css|image\/svg\+xml/;

function clientAcceptsGzip(req) {
  return /\bgzip\b/i.test(String(req?.headers?.['accept-encoding'] || ''));
}

function sendCompressedOrRaw(req, res, statusCode, contentType, rawBuffer, extraHeaders = {}) {
  const headers = {
    ...SECURITY_HEADERS,
    ...extraHeaders,
    'Content-Type': contentType,
  };

  if (req && clientAcceptsGzip(req) && COMPRESSIBLE_RE.test(contentType) && rawBuffer.length >= 1024) {
    const compressed = zlib.gzipSync(rawBuffer, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
    headers['Content-Length'] = compressed.length;
    res.writeHead(statusCode, headers);
    res.end(compressed);
    return;
  }

  headers['Content-Length'] = rawBuffer.length;
  res.writeHead(statusCode, headers);
  res.end(rawBuffer);
}

/**
 * Serializes a JSON payload with security headers and optional gzip compression.
 */
function sendJson(res, statusCode, payload, extraHeaders = {}, req = null) {
  const rawBuffer = Buffer.from(JSON.stringify(payload), 'utf8');
  sendCompressedOrRaw(req, res, statusCode, 'application/json; charset=utf-8', rawBuffer, extraHeaders);
}

/**
 * Reads and parses a bounded JSON request body.
 */
function readJsonBody(req, maxBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        reject(new AppError('Payload too large', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new AppError('Invalid JSON body', 400));
      }
    });
    req.on('error', (err) => {
      if (!settled) reject(err);
    });
  });
}

/**
 * Serves static files from publicDir with path-traversal protection and cache headers.
 */
function serveStaticFile(req, res, reqPath, publicDir) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.normalize(path.join(publicDir, safePath));
  if (resolved !== publicDir && !resolved.startsWith(publicDir + path.sep)) {
    sendJson(res, 403, { error: 'Forbidden' }, {}, req);
    return;
  }
  fs.readFile(resolved, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'Not found' }, {}, req);
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=3600';
    sendCompressedOrRaw(req, res, 200, contentType, data, { 'Cache-Control': cacheControl });
  });
}

module.exports = {
  sendJson,
  readJsonBody,
  serveStaticFile,
};
