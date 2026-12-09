const {
  CAMPUS_LOCATIONS,
  ITEM_CATEGORIES,
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
} = require('../config');
const { COLOR_PALETTE } = require('../utils/imageAnalysis');
const { getSafeHandoffLocationDetails } = require('../agents/recoveryAgent');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

const VALID_LOCATION_IDS = new Set(CAMPUS_LOCATIONS.map((l) => l.id));
const VALID_CATEGORIES = new Set(ITEM_CATEGORIES);
const STRICT_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,([A-Za-z0-9+/=\s]+)$/i;
const UNSAFE_SVG_RE = /<\s*script\b|<\s*foreignObject\b|\bon[a-z]+\s*=|javascript\s*:/i;

/**
 * Masks an email address or phone number so public listings do not expose raw PII.
 * @param {string} contact
 * @returns {string}
 */
function maskContact(contact) {
  const val = String(contact || '').trim();
  if (!val) return '';
  if (val.includes('@')) {
    const [local, domain] = val.split('@');
    const maskedLocal =
      local.length <= 2
        ? `${local[0] || '*'}*`
        : `${local[0]}${'*'.repeat(Math.min(4, local.length - 1))}`;
    return `${maskedLocal}@${domain}`;
  }
  if (val.length <= 4) return '****';
  return `${'*'.repeat(Math.max(2, val.length - 4))}${val.slice(-4)}`;
}

/**
 * Validates incoming item report payloads against strict schema and media limits.
 * @param {unknown} body
 * @returns {string|null} Validation error message or null when valid.
 */
function validateItemPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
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
  if (body.reporterName.trim().length > 100) return 'reporterName must be 100 characters or fewer';
  if (body.reporterContact.trim().length > 120) return 'reporterContact must be 120 characters or fewer';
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
    if (typeof body.imageData !== 'string') {
      return 'imageData must be a base64 PNG, JPEG, WebP, or SVG data URL';
    }
    if (body.imageData.length > 4 * 1024 * 1024) {
      return 'imageData exceeds 4 MB limit';
    }
    const match = body.imageData.match(STRICT_DATA_URL_RE);
    if (!match) {
      return 'imageData must be a valid base64 PNG, JPEG, WebP, or SVG data URL';
    }
    if (match[1].toLowerCase() === 'svg+xml') {
      const decodedSvg = Buffer.from(match[2].replace(/\s+/g, ''), 'base64').toString('utf8');
      if (UNSAFE_SVG_RE.test(decodedSvg)) {
        return 'SVG image contains disallowed active content';
      }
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
  if (body.imageSignature !== undefined) {
    if (
      !Array.isArray(body.imageSignature) ||
      body.imageSignature.length > 48 ||
      body.imageSignature.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1)
    ) {
      return 'imageSignature must be an array of up to 48 normalized numbers between 0 and 1';
    }
  }
  return null;
}

/**
 * Validates ownership verification answer payloads.
 * @param {unknown} body
 * @returns {string|null}
 */
function validateVerificationBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Request body must be a JSON object';
  }
  if (!Array.isArray(body.answers) || body.answers.length === 0 || body.answers.length > 10) {
    return 'answers must be a non-empty array of up to 10 responses';
  }
  if (body.answers.some((a) => typeof a !== 'string' || a.length > 1000)) {
    return 'each answer must be a string of 1000 characters or fewer';
  }
  return null;
}

/**
 * Strips private finder details, edit tokens, raw image blobs, and embeddings from public item payloads.
 * @param {object} item
 * @returns {object|null}
 */
function sanitizeItemForClient(item) {
  if (!item) return null;
  const { privateDetails, imageData, editToken, aiAttributes, hasImage: precomputedHasImage, hasPrivateDetails: precomputedHasPrivate, ...publicItem } = item;
  const { embedding, ...safeAttributes } = aiAttributes || {};
  const hasImage = precomputedHasImage !== undefined ? Boolean(precomputedHasImage) : Boolean(imageData && imageData.length > 0);
  const hasPrivateDetails =
    precomputedHasPrivate !== undefined
      ? Boolean(precomputedHasPrivate)
      : Boolean(privateDetails && privateDetails.trim().length > 0);
  return {
    ...publicItem,
    reporterContact: maskContact(publicItem.reporterContact),
    aiAttributes: safeAttributes,
    hasImage,
    imageUrl: hasImage ? `/api/items/${encodeURIComponent(item.id)}/image` : '',
    hasPrivateDetails,
  };
}

/**
 * Redacts private handoff codes and claim tokens from public match payloads.
 * @param {object} match
 * @param {Map<string, object>} [itemMap]
 * @returns {object}
 */
function sanitizeMatchForPublic(match, itemMap) {
  const { handoffCode, claimToken, handoffAttempts, ...safeMatch } = match;
  const foundItem = itemMap ? itemMap.get(match.foundItemId) || null : null;
  const deskDetails = foundItem ? getSafeHandoffLocationDetails(foundItem) : null;
  return {
    ...safeMatch,
    hasHandoffCode: Boolean(handoffCode),
    handoffMapsUrl: deskDetails ? deskDetails.mapsUrl : '',
    lostItem: itemMap ? itemMap.get(match.lostItemId) || null : undefined,
    foundItem,
  };
}

/**
 * Creates a sliding-window IP rate limiter.
 * @param {{ windowMs?: number, maxRequests?: number }} [opts]
 */
function createRateLimiter({ windowMs = RATE_LIMIT_WINDOW_MS, maxRequests = RATE_LIMIT_MAX_REQUESTS } = {}) {
  const buckets = new Map();
  return (clientIp) => {
    const now = Date.now();
    const key = clientIp || 'unknown';
    let entry = buckets.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { windowStart: now, count: 0 };
    }
    entry.count += 1;
    buckets.set(key, entry);
    if (buckets.size > 1000) {
      for (const [k, v] of buckets.entries()) {
        if (now - v.windowStart >= windowMs) buckets.delete(k);
      }
    }
    const remaining = Math.max(0, maxRequests - entry.count);
    const retryAfterSec = Math.ceil((entry.windowStart + windowMs - now) / 1000);
    return {
      allowed: entry.count <= maxRequests,
      remaining,
      retryAfterSec: Math.max(1, retryAfterSec),
    };
  };
}

module.exports = {
  SECURITY_HEADERS,
  STRICT_DATA_URL_RE,
  maskContact,
  validateItemPayload,
  validateVerificationBody,
  sanitizeItemForClient,
  sanitizeMatchForPublic,
  createRateLimiter,
};
