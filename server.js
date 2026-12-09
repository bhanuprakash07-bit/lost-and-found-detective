const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { PORT, CAMPUS_LOCATIONS, ITEM_CATEGORIES, MATCH_WEIGHTS, GEMINI_API_KEY } = require('./src/config');
const { initDb, queries } = require('./src/db');
const { seedDatabase, SAMPLE_IMAGES } = require('./src/seed');
const {
  processNewItemReport,
  runAutonomousSweep,
  submitMatchVerification,
  confirmMatchRecovery,
  dismissMatch,
  withdrawItem,
} = require('./src/agents/orchestrator');
const { COLOR_PALETTE } = require('./src/utils/imageAnalysis');

const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'",
};

const VALID_LOCATION_IDS = new Set(CAMPUS_LOCATIONS.map((l) => l.id));
const VALID_CATEGORIES = new Set(ITEM_CATEGORIES);

function validateItemPayload(body) {
  if (!body || typeof body !== 'object') {
    return 'Request body must be a JSON object';
  }
  if (!['lost', 'found'].includes(body.type)) {
    return 'type must be "lost" or "found"';
  }
  const requiredStrings = ['title', 'category', 'description', 'reporterName', 'reporterContact'];
  for (const field of requiredStrings) {
    if (typeof body[field] !== 'string' || body[field].trim().length === 0) {
      return 'title, category, description, reporterName, and reporterContact are required';
    }
  }
  if (body.title.trim().length > 140) return 'title must be 140 characters or fewer';
  if (body.description.trim().length > 2000) return 'description must be 2000 characters or fewer';
  if (body.privateDetails && (typeof body.privateDetails !== 'string' || body.privateDetails.length > 1000)) {
    return 'privateDetails must be 1000 characters or fewer';
  }
  if (!VALID_CATEGORIES.has(body.category)) {
    return `category must be one of: ${ITEM_CATEGORIES.join(', ')}`;
  }
  if (body.locationId && !VALID_LOCATION_IDS.has(body.locationId)) {
    return 'locationId is not a recognized campus location';
  }
  if (body.eventTimestamp && Number.isNaN(Date.parse(body.eventTimestamp))) {
    return 'eventTimestamp must be a valid date/time';
  }
  if (body.imageData) {
    if (typeof body.imageData !== 'string' || !/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,/i.test(body.imageData)) {
      return 'imageData must be a base64 PNG, JPEG, WebP, or SVG data URL';
    }
    if (body.imageData.length > 4 * 1024 * 1024) {
      return 'imageData exceeds 4 MB limit';
    }
  }
  if (body.imagePalette !== undefined) {
    if (
      !Array.isArray(body.imagePalette) ||
      body.imagePalette.length > 4 ||
      body.imagePalette.some((c) => typeof c !== 'string' || !COLOR_PALETTE[c.toLowerCase()])
    ) {
      return 'imagePalette must contain up to 4 recognized color names';
    }
  }
  return null;
}

function sanitizeItemForClient(item) {
  if (!item) return null;
  const { privateDetails, ...publicItem } = item;
  return {
    ...publicItem,
    hasPrivateDetails: Boolean(privateDetails && privateDetails.trim().length > 0),
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function buildDashboardPayload() {
  const items = queries.listItems().map(sanitizeItemForClient);
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const matches = queries.listMatches().map((m) => ({
    ...m,
    lostItem: itemMap.get(m.lostItemId) || null,
    foundItem: itemMap.get(m.foundItemId) || null,
  }));
  const notifications = queries.listNotifications(50);
  const traces = queries.listTraces(50);

  const stats = {
    totalItems: items.length,
    lostCount: items.filter((i) => i.type === 'lost').length,
    foundCount: items.filter((i) => i.type === 'found').length,
    activeMatches: matches.filter((m) => !['RECOVERED', 'REJECTED', 'DISMISSED'].includes(m.status)).length,
    verifiedCount: matches.filter((m) => ['VERIFIED', 'HANDOFF_SCHEDULED', 'RECOVERED'].includes(m.status)).length,
    recoveredCount: matches.filter((m) => m.status === 'RECOVERED').length,
    unreadNotifications: notifications.filter((n) => !n.isRead).length,
  };

  return {
    engineMode: GEMINI_API_KEY ? 'gemini-multimodal' : 'local-detective-engine',
    stats,
    items,
    matches,
    notifications,
    traces,
  };
}

function serveStaticFile(reqPath, res) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  fs.readFile(resolved, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    });
    res.end(data);
  });
}

function createAppServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        const items = queries.listItems();
        return sendJson(res, 200, {
          ok: true,
          engineMode: GEMINI_API_KEY ? 'gemini-multimodal' : 'local-detective-engine',
          itemCount: items.length,
        });
      }

      if (req.method === 'GET' && pathname === '/api/meta') {
        return sendJson(res, 200, {
          locations: CAMPUS_LOCATIONS,
          categories: ITEM_CATEGORIES,
          weights: MATCH_WEIGHTS,
          sampleImages: SAMPLE_IMAGES,
        });
      }

      if (req.method === 'GET' && pathname === '/api/dashboard') {
        return sendJson(res, 200, buildDashboardPayload());
      }

      if (req.method === 'POST' && pathname === '/api/items') {
        const body = await readJsonBody(req);
        const validationError = validateItemPayload(body);
        if (validationError) {
          return sendJson(res, 400, { error: validationError });
        }
        const result = await processNewItemReport(body);
        return sendJson(res, 201, {
          traceGroupId: result.traceGroupId,
          item: sanitizeItemForClient(result.item),
          matches: result.matches,
        });
      }

      const deleteItemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteItemMatch) {
        const itemId = decodeURIComponent(deleteItemMatch[1]);
        const removed = withdrawItem(itemId);
        return sendJson(res, 200, { ok: true, removedId: removed.id });
      }

      if (req.method === 'POST' && pathname === '/api/sweep') {
        const result = await runAutonomousSweep();
        return sendJson(res, 200, result);
      }

      const verifyMatch = pathname.match(/^\/api\/matches\/([^/]+)\/verify$/);
      if (req.method === 'POST' && verifyMatch) {
        const matchId = decodeURIComponent(verifyMatch[1]);
        const body = await readJsonBody(req);
        if (!Array.isArray(body.answers)) {
          return sendJson(res, 400, { error: 'answers array is required' });
        }
        const updated = await submitMatchVerification(matchId, body.answers);
        return sendJson(res, 200, { match: updated });
      }

      const dismissMatchRoute = pathname.match(/^\/api\/matches\/([^/]+)\/dismiss$/);
      if (req.method === 'POST' && dismissMatchRoute) {
        const matchId = decodeURIComponent(dismissMatchRoute[1]);
        const updated = dismissMatch(matchId);
        return sendJson(res, 200, { match: updated });
      }

      const recoverMatch = pathname.match(/^\/api\/matches\/([^/]+)\/recover$/);
      if (req.method === 'POST' && recoverMatch) {
        const matchId = decodeURIComponent(recoverMatch[1]);
        const body = await readJsonBody(req);
        if (!body.handoffCode) {
          return sendJson(res, 400, { error: 'handoffCode is required' });
        }
        const updated = confirmMatchRecovery(matchId, body.handoffCode);
        return sendJson(res, 200, { match: updated });
      }

      if (req.method === 'POST' && pathname === '/api/notifications/read-all') {
        const notifications = queries.markAllNotificationsRead();
        return sendJson(res, 200, { ok: true, notifications });
      }

      const readNotif = pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
      if (req.method === 'POST' && readNotif) {
        const notifId = decodeURIComponent(readNotif[1]);
        const updated = queries.markNotificationRead(notifId);
        return sendJson(res, 200, { notification: updated });
      }

      if (req.method === 'POST' && pathname === '/api/demo/reset') {
        await seedDatabase({ reset: true });
        return sendJson(res, 200, { ok: true, dashboard: buildDashboardPayload() });
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        return serveStaticFile(pathname, res);
      }

      return sendJson(res, 404, { error: 'Route not found' });
    } catch (err) {
      const status = err.message === 'Match not found' || err.message === 'Item not found' ? 404 : 400;
      return sendJson(res, status, { error: err.message || 'Request failed' });
    }
  });
}

async function startServer({ port = PORT, host = '0.0.0.0', autoSeed = true, dbPath } = {}) {
  initDb(dbPath);
  if (autoSeed) {
    await seedDatabase({ reset: false });
  }
  const server = createAppServer();
  await new Promise((resolve) => server.listen(port, host, resolve));
  return server;
}

if (require.main === module) {
  startServer()
    .then((server) => {
      const addr = server.address();
      console.log(`Lost & Found Detective running at http://localhost:${addr.port}`);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

module.exports = { createAppServer, startServer };
