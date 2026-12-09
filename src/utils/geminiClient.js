const { GEMINI_API_KEY, GEMINI_MODEL } = require('../config');

async function callGeminiJson({ prompt, imageData = '' }) {
  if (!GEMINI_API_KEY) {
    return null;
  }

  const parts = [{ text: prompt }];

  if (imageData && imageData.startsWith('data:')) {
    const match = imageData.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      const mimeType = match[1];
      const base64Data = match[2];
      // Gemini supports raster formats directly (png, jpeg, webp)
      if (['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) {
        parts.push({
          inline_data: {
            mime_type: mimeType,
            data: base64Data,
          },
        });
      }
    }
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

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

module.exports = { callGeminiJson };
