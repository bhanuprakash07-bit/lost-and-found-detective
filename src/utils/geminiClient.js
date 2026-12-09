const config = require('../config');

function getGeminiConfig() {
  return {
    apiKey: (process.env.GEMINI_API_KEY ?? config.GEMINI_API_KEY ?? '').trim(),
    model: (process.env.GEMINI_MODEL ?? config.GEMINI_MODEL ?? 'gemini-2.5-flash').trim(),
    embeddingModel: (process.env.GEMINI_EMBEDDING_MODEL ?? config.GEMINI_EMBEDDING_MODEL ?? 'gemini-embedding-001').trim(),
  };
}

/**
 * Wraps untrusted user text inside XML-style boundaries to mitigate prompt injection.
 */
function wrapUntrustedInput(tagName, text) {
  const safeTag = String(tagName).replace(/[^a-zA-Z0-9_-]/g, '');
  const sanitized = String(text || '')
    .replace(new RegExp(`</?${safeTag}>`, 'gi'), '')
    .trim();
  return `<${safeTag}>\n${sanitized}\n</${safeTag}>`;
}

function appendInlineImage(parts, imageData) {
  if (!imageData || typeof imageData !== 'string' || !imageData.startsWith('data:')) {
    return;
  }
  const match = imageData.match(/^data:([^;]+);base64,(.+)$/s);
  if (!match) return;
  const mimeType = match[1].toLowerCase();
  const base64Data = match[2].replace(/\s+/g, '');
  // Gemini supports raster formats directly (png, jpeg, webp)
  if (['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(mimeType)) {
    parts.push({
      inline_data: {
        mime_type: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
        data: base64Data,
      },
    });
  }
}

async function callGeminiJson({ prompt, imageData = '', additionalImages = [] }) {
  const { apiKey, model } = getGeminiConfig();
  if (!apiKey) {
    return null;
  }

  const parts = [{ text: prompt }];
  appendInlineImage(parts, imageData);
  for (const extraImg of additionalImages) {
    appendInlineImage(parts, extraImg);
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });
    if (!res.ok) {
      return null;
    }
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return null;
    return JSON.parse(rawText);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function callGeminiEmbed(text) {
  const { apiKey, embeddingModel } = getGeminiConfig();
  if (!apiKey || !text || !String(text).trim()) {
    return null;
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(embeddingModel)}:embedContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        content: {
          parts: [{ text: String(text).slice(0, 2000) }],
        },
      }),
    });
    if (!res.ok) {
      return null;
    }
    const data = await res.json();
    const values = data?.embedding?.values;
    if (!Array.isArray(values) || values.length === 0) {
      return null;
    }
    return values.map((v) => Number(v));
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  getGeminiConfig,
  wrapUntrustedInput,
  callGeminiJson,
  callGeminiEmbed,
};
