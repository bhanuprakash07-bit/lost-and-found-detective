const config = require('../config');

let cachedToken = null;
let tokenExpiresAt = 0;

function getFirestoreConfig() {
  const projectId = (process.env.FIRESTORE_PROJECT_ID ?? config.FIRESTORE_PROJECT_ID ?? '').trim();
  const enabled = process.env.ENABLE_FIRESTORE === 'true' || (config.ENABLE_FIRESTORE && Boolean(projectId));
  return {
    enabled: Boolean(enabled && projectId),
    projectId,
  };
}

async function getAccessToken() {
  if (process.env.GOOGLE_ACCESS_TOKEN) {
    return process.env.GOOGLE_ACCESS_TOKEN.trim();
  }
  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt - 30_000) {
    return cachedToken;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: controller.signal,
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.access_token) return null;
    cachedToken = data.access_token;
    tokenExpiresAt = now + (Number(data.expires_in) || 3600) * 1000;
    return cachedToken;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFirestoreDocument(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return { fields };
}

async function syncDocument(collection, docId, payload) {
  const { enabled, projectId } = getFirestoreConfig();
  if (!enabled) return false;
  const token = await getAccessToken();
  if (!token) return false;

  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify(toFirestoreDocument(payload)),
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function deleteDocument(collection, docId) {
  const { enabled, projectId } = getFirestoreConfig();
  if (!enabled) return false;
  const token = await getAccessToken();
  if (!token) return false;

  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  }
}

module.exports = {
  getFirestoreConfig,
  toFirestoreDocument,
  syncDocument,
  deleteDocument,
};
