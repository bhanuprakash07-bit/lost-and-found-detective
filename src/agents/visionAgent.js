const { callGeminiJson } = require('../utils/geminiClient');
const { analyzeItemLocally } = require('../utils/imageAnalysis');

async function runVisionAgent(item, options = {}) {
  const localAttributes = analyzeItemLocally({
    ...item,
    imagePalette: options.imagePalette,
  });

  // Upgrade with Gemini Multimodal Vision if GEMINI_API_KEY is configured
  const geminiResult = await callGeminiJson({
    imageData: item.imageData,
    prompt: `You are the Intake & Image Intelligence Agent for a campus Lost & Found system.
Analyze this ${item.type} item report and optional image.
Title: ${item.title}
Category: ${item.category}
Description: ${item.description}

Return JSON with:
{
  "objectType": "string",
  "dominantColors": ["lowercase color names"],
  "brands": ["lowercase brand names"],
  "materials": ["lowercase materials"],
  "keywords": ["distinctive lowercase keywords"],
  "ocrHints": ["visible text, IDs, or logos"],
  "visualTags": ["concise visual tags"]
}`,
  });

  if (geminiResult && typeof geminiResult === 'object') {
    const merged = {
      ...localAttributes,
      objectType: geminiResult.objectType || localAttributes.objectType,
      dominantColors: Array.isArray(geminiResult.dominantColors) && geminiResult.dominantColors.length
        ? geminiResult.dominantColors.map((s) => String(s).toLowerCase())
        : localAttributes.dominantColors,
      brands: Array.from(new Set([
        ...localAttributes.brands,
        ...(Array.isArray(geminiResult.brands) ? geminiResult.brands.map((s) => String(s).toLowerCase()) : []),
      ])),
      materials: Array.from(new Set([
        ...localAttributes.materials,
        ...(Array.isArray(geminiResult.materials) ? geminiResult.materials.map((s) => String(s).toLowerCase()) : []),
      ])),
      keywords: Array.from(new Set([
        ...localAttributes.keywords,
        ...(Array.isArray(geminiResult.keywords) ? geminiResult.keywords.map((s) => String(s).toLowerCase()) : []),
      ])).slice(0, 28),
      ocrHints: Array.from(new Set([
        ...localAttributes.ocrHints,
        ...(Array.isArray(geminiResult.ocrHints) ? geminiResult.ocrHints.map((s) => String(s)) : []),
      ])),
      visualTags: Array.from(new Set([
        ...localAttributes.visualTags,
        ...(Array.isArray(geminiResult.visualTags) ? geminiResult.visualTags.map((s) => String(s).toLowerCase()) : []),
      ])),
      analysisSource: 'gemini-multimodal-vision',
    };
    return merged;
  }

  return localAttributes;
}

module.exports = { runVisionAgent };
