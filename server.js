const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const { PORT, CAMPUS_LOCATIONS, ITEM_CATEGORIES, MATCH_WEIGHTS } = require('./src/config');
const { initDb, closeDb, queries } = require('./src/db');
const { seedDatabase, SAMPLE_IMAGES } = require('./src/seed');
const {
  processNewItemReport,
  runAutonomousSweep,
  submitMatchVerification,
  confirmMatchRecovery,
  dismissMatch,
  withdrawItem,
  startAutonomousScheduler,
} = require('./src/agents/orchestrator');
const { COLOR_PALETTE } = require('./src/utils/imageAnalysis');
const { getGeminiConfig } = require('./src/utils/geminiClient');
const { getFirestoreConfig } = require('./src/utils/firestoreClient');
const { sendJson, readJsonBody, serveStaticFile } = require('./src/utils/http');
const { AppError } = require('./src/utils/errors');
const {
  SECURITY_HEADERS,
  STRICT_DATA_URL_RE,
  maskContact,
  validateItemPayload,
  validateVerificationBody,
  sanitizeItemForClient,
  sanitizeMatchForPublic,
  createRateLimiter,
} = require('./src/middleware/security');

const PUBLIC_DIR = path.join(__dirname, 'public');

function getGoogleServicesStatus() {
  const { apiKey, model, embeddingModel } = getGeminiConfig();
  const firestoreCfg = getFirestoreConfig();
  return {
    geminiEnabled: Boolean(apiKey),
    geminiModel: model,
    geminiEmbeddingModel: embeddingModel,
    cloudRun: Boolean(process.env.K_SERVICE),
    firestoreEnabled: firestoreCfg.enabled,
    firestoreProjectId: firestoreCfg.projectId || null,
  };
}

function computeStatsSinglePass(items, matches, notifications) {
  let lostCount = 0;
  let foundCount = 0;
  for (const item of items) {
    if (item.type === 'lost') lostCount += 1;
    else if (item.type === 'found') foundCount += 1;
  }

  let activeMatches = 0;
  let verifiedCount = 0;
  let recoveredCount = 0;
  for (const m of matches) {
    if (!['RECOVERED', 'REJECTED', 'DISMISSED'].includes(m.status)) activeMatches += 1;
    if (['VERIFIED', 'HANDOFF_SCHEDULED', 'RECOVERED'].includes(m.status)) verifiedCount += 1;
    if (m.status === 'RECOVERED') recoveredCount += 1;
  }

  let unreadNotifications = 0;
  for (const n of notifications) {
    if (!n.isRead) unreadNotifications += 1;
  }

  return {
    totalItems: items.length,
    lostCount,
    foundCount,
    activeMatches,
    verifiedCount,
    recoveredCount,
    unreadNotifications,
  };
}

/**
 * Builds the sanitized dashboard snapshot using lightweight item summaries (no image blobs).
 */
function buildDashboardPayload() {
  const items = queries.listItemsSummary().map(sanitizeItemForClient);
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const matches = queries.listMatches().map((m) => sanitizeMatchForPublic(m, itemMap));
  const notifications = queries.listNotifications(50).map((n) => ({
    ...n,
    recipientContact: maskContact(n.recipientContact),
  }));
  const traces = queries.listTraces(50);
  const googleServices = getGoogleServicesStatus();

  return {
    engineMode: googleServices.geminiEnabled ? 'gemini-multimodal' : 'local-detective-engine',
    googleServices,
    stats: computeStatsSinglePass(items, matches, notifications),
    items,
    matches,
    notifications,
    traces,
  };
}

function serveItemImage(req, res, itemId) {
  const item = queries.getItemById(itemId);
  if (!item || !item.imageData) {
    return sendJson(res, 404, { error: 'Image not found' }, {}, req);
  }
  const match = item.imageData.match(STRICT_DATA_URL_RE);
  if (!match) {
    return sendJson(res, 404, { error: 'Invalid image format' }, {}, req);
  }
  const subtype = match[1].toLowerCase();
  const mime = subtype === 'jpg' ? 'image/jpeg' : `image/${subtype}`;
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': mime,
    'Content-Length': buffer.length,
    'Cache-Control': 'public, max-age=3600',
  };
  if (subtype === 'svg+xml') {
    headers['Content-Security-Policy'] = 'sandbox';
  }
  res.writeHead(200, headers);
  return res.end(buffer);
}

/**
 * Creates the HTTP server with security headers, rate limiting, and API routes.
 */
function createAppServer(options = {}) {
  const checkRateLimit = createRateLimiter(options.rateLimit);

  return http.createServer(async (req, res) => {
    try {
      if ((req.url || '').length > 2048) {
        return sendJson(res, 414, { error: 'URI too long' }, {}, req);
      }

      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      if (['POST', 'DELETE', 'PUT', 'PATCH'].includes(req.method)) {
        const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'local';
        const limit = checkRateLimit(clientIp);
        if (!limit.allowed) {
          return sendJson(
            res,
            429,
            { error: 'Rate limit exceeded. Please try again shortly.' },
            { 'Retry-After': String(limit.retryAfterSec) },
            req
          );
        }
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        const googleServices = getGoogleServicesStatus();
        return sendJson(res, 200, {
          ok: true,
          engineMode: googleServices.geminiEnabled ? 'gemini-multimodal' : 'local-detective-engine',
          itemCount: queries.countItems(),
          googleServices,
        }, {}, req);
      }

      if (req.method === 'GET' && pathname === '/api/meta') {
        return sendJson(res, 200, {
          locations: CAMPUS_LOCATIONS,
          categories: ITEM_CATEGORIES,
          weights: MATCH_WEIGHTS,
          colorPalette: COLOR_PALETTE,
          sampleImages: SAMPLE_IMAGES,
        }, { 'Cache-Control': 'public, max-age=300' }, req);
      }

      if (req.method === 'GET' && pathname === '/api/dashboard') {
        return sendJson(res, 200, buildDashboardPayload(), {}, req);
      }

      const itemImageMatch = pathname.match(/^\/api\/items\/([^/]+)\/image$/);
      if (req.method === 'GET' && itemImageMatch) {
        return serveItemImage(req, res, decodeURIComponent(itemImageMatch[1]));
      }

      if (req.method === 'POST' && pathname === '/api/items') {
        const body = await readJsonBody(req);
        const validationError = validateItemPayload(body);
        if (validationError) {
          return sendJson(res, 400, { error: validationError }, {}, req);
        }
        const result = await processNewItemReport(body);
        return sendJson(res, 201, {
          traceGroupId: result.traceGroupId,
          editToken: result.editToken,
          item: sanitizeItemForClient(result.item),
          matches: result.matches.map((m) => sanitizeMatchForPublic(m)),
        }, {}, req);
      }

      const deleteItemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteItemMatch) {
        const itemId = decodeURIComponent(deleteItemMatch[1]);
        const editToken = String(req.headers['x-edit-token'] || '');
        const removed = withdrawItem(itemId, editToken);
        return sendJson(res, 200, { ok: true, removedId: removed.id }, {}, req);
      }

      if (req.method === 'POST' && pathname === '/api/sweep') {
        const result = await runAutonomousSweep();
        return sendJson(res, 200, result, {}, req);
      }

      const verifyMatch = pathname.match(/^\/api\/matches\/([^/]+)\/verify$/);
      if (req.method === 'POST' && verifyMatch) {
        const matchId = decodeURIComponent(verifyMatch[1]);
        const body = await readJsonBody(req);
        const errMsg = validateVerificationBody(body);
        if (errMsg) {
          return sendJson(res, 400, { error: errMsg }, {}, req);
        }
        const updated = await submitMatchVerification(matchId, body.answers);
        return sendJson(res, 200, { match: updated }, {}, req);
      }

      const handoffRoute = pathname.match(/^\/api\/matches\/([^/]+)\/handoff$/);
      if (req.method === 'GET' && handoffRoute) {
        const matchId = decodeURIComponent(handoffRoute[1]);
        const token = url.searchParams.get('token') || req.headers['x-claim-token'] || '';
        const match = queries.getMatchById(matchId);
        if (!match) {
          return sendJson(res, 404, { error: 'Match not found' }, {}, req);
        }
        if (!match.claimToken || !token) {
          return sendJson(res, 403, { error: 'Valid claim token required' }, {}, req);
        }
        const a = Buffer.from(String(token), 'utf8');
        const b = Buffer.from(String(match.claimToken), 'utf8');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return sendJson(res, 403, { error: 'Invalid claim token' }, {}, req);
        }
        return sendJson(res, 200, {
          matchId: match.id,
          handoffCode: match.handoffCode,
          handoffLocation: match.handoffLocation,
        }, {}, req);
      }

      const dismissMatchRoute = pathname.match(/^\/api\/matches\/([^/]+)\/dismiss$/);
      if (req.method === 'POST' && dismissMatchRoute) {
        const matchId = decodeURIComponent(dismissMatchRoute[1]);
        const updated = dismissMatch(matchId);
        return sendJson(res, 200, { match: sanitizeMatchForPublic(updated) }, {}, req);
      }

      const recoverMatch = pathname.match(/^\/api\/matches\/([^/]+)\/recover$/);
      if (req.method === 'POST' && recoverMatch) {
        const matchId = decodeURIComponent(recoverMatch[1]);
        const body = await readJsonBody(req);
        if (typeof body.handoffCode !== 'string' || body.handoffCode.trim().length === 0 || body.handoffCode.length > 16) {
          return sendJson(res, 400, { error: 'handoffCode string is required' }, {}, req);
        }
        const updated = confirmMatchRecovery(matchId, body.handoffCode);
        return sendJson(res, 200, { match: sanitizeMatchForPublic(updated) }, {}, req);
      }

      if (req.method === 'POST' && pathname === '/api/notifications/read-all') {
        const notifications = queries.markAllNotificationsRead().map((n) => ({
          ...n,
          recipientContact: maskContact(n.recipientContact),
        }));
        return sendJson(res, 200, { ok: true, notifications }, {}, req);
      }

      const readNotif = pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
      if (req.method === 'POST' && readNotif) {
        const notifId = decodeURIComponent(readNotif[1]);
        const updated = queries.markNotificationRead(notifId);
        if (!updated) {
          return sendJson(res, 404, { error: 'Notification not found' }, {}, req);
        }
        return sendJson(res, 200, {
          notification: {
            ...updated,
            recipientContact: maskContact(updated.recipientContact),
          },
        }, {}, req);
      }

      if (req.method === 'POST' && pathname === '/api/demo/reset') {
        await seedDatabase({ reset: true });
        return sendJson(res, 200, { ok: true, dashboard: buildDashboardPayload() }, {}, req);
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        return serveStaticFile(req, res, pathname, PUBLIC_DIR);
      }

      return sendJson(res, 404, { error: 'Route not found' }, {}, req);
    } catch (err) {
      const status = err instanceof AppError ? err.statusCode : (err.statusCode || 400);
      return sendJson(res, status, { error: err.message || 'Request failed' }, {}, req);
    }
  });
}

/**
 * Starts the HTTP server, initializes SQLite, optionally seeds demo data, and wires graceful shutdown.
 */
async function startServer({
  port = PORT,
  host = '0.0.0.0',
  autoSeed = true,
  dbPath,
  rateLimit,
  enableScheduler = false,
} = {}) {
  initDb(dbPath);
  if (autoSeed) {
    await seedDatabase({ reset: false });
  }
  const server = createAppServer({ rateLimit });
  await new Promise((resolve) => server.listen(port, host, resolve));
  const stopScheduler = enableScheduler ? startAutonomousScheduler() : null;
  if (stopScheduler) {
    server.on('close', stopScheduler);
  }
  return server;
}

if (require.main === module) {
  startServer({ enableScheduler: true })
    .then((server) => {
      const addr = server.address();
      console.log(`Lost & Found Detective running at http://localhost:${addr.port}`);
      const shutdown = () => {
        server.close(() => {
          closeDb();
          process.exit(0);
        });
      };
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

module.exports = {
  createAppServer,
  startServer,
  validateItemPayload,
  maskContact,
};
