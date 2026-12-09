const { CAMPUS_LOCATIONS, MATCH_WEIGHTS } = require('../config');
const { COLOR_PALETTE, tokenize, expandWithSynonyms } = require('./imageAnalysis');

const LOCATION_MAP = new Map(CAMPUS_LOCATIONS.map((loc) => [loc.id, loc]));

function getBigrams(tokens) {
  const bigrams = [];
  for (let i = 0; i < tokens.length - 1; i += 1) {
    bigrams.push(`${tokens[i]}_${tokens[i + 1]}`);
  }
  return bigrams;
}

function jaccardSimilarity(arrA, arrB) {
  const setA = new Set(arrA);
  const setB = new Set(arrB);
  if (setA.size === 0 && setB.size === 0) return 0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    dot += vecA[i] * vecB[i];
    magA += vecA[i] * vecA[i];
    magB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

function getItemTokens(item) {
  if (Array.isArray(item.aiAttributes?.keywords) && item.aiAttributes.keywords.length > 0) {
    return item.aiAttributes.keywords;
  }
  return expandWithSynonyms(tokenize(`${item.title} ${item.description}`));
}

function getTitleTokens(item) {
  if (Array.isArray(item.aiAttributes?.titleTokens) && item.aiAttributes.titleTokens.length > 0) {
    return item.aiAttributes.titleTokens;
  }
  return expandWithSynonyms(tokenize(item.title));
}

function computeTextSimilarity(itemA, itemB) {
  const tokensA = getItemTokens(itemA);
  const tokensB = getItemTokens(itemB);

  const unigramJaccard = jaccardSimilarity(tokensA, tokensB);
  const bigramJaccard = jaccardSimilarity(getBigrams(tokensA), getBigrams(tokensB));
  const sameCategory = itemA.category === itemB.category ? 1 : 0;

  const brandsA = itemA.aiAttributes?.brands || [];
  const brandsB = itemB.aiAttributes?.brands || [];
  const brandOverlap = brandsA.length && brandsB.length ? jaccardSimilarity(brandsA, brandsB) : 0;

  const lexicalRaw =
    0.42 * unigramJaccard +
    0.18 * bigramJaccard +
    0.26 * sameCategory +
    0.14 * brandOverlap;

  const titleOverlap = jaccardSimilarity(getTitleTokens(itemA), getTitleTokens(itemB));
  let blended = Math.min(1, lexicalRaw + 0.18 * titleOverlap);

  const embA = itemA.aiAttributes?.embedding;
  const embB = itemB.aiAttributes?.embedding;
  if (Array.isArray(embA) && Array.isArray(embB) && embA.length > 0 && embA.length === embB.length) {
    const embSim = Math.max(0, Math.min(1, cosineSimilarity(embA, embB)));
    blended = Math.min(1, 0.55 * blended + 0.45 * embSim);
  }

  return Number(blended.toFixed(4));
}

function computeColorPaletteSimilarity(colorsA = [], colorsB = []) {
  if (!colorsA.length || !colorsB.length) return 0.4;
  const exactOverlap = jaccardSimilarity(colorsA, colorsB);

  let minDist = Infinity;
  for (const cA of colorsA) {
    const rgbA = COLOR_PALETTE[cA];
    if (!rgbA) continue;
    for (const cB of colorsB) {
      const rgbB = COLOR_PALETTE[cB];
      if (!rgbB) continue;
      const d = Math.hypot(rgbA[0] - rgbB[0], rgbA[1] - rgbB[1], rgbA[2] - rgbB[2]);
      if (d < minDist) minDist = d;
    }
  }
  const maxRgbDist = Math.hypot(255, 255, 255);
  const rgbProx = Number.isFinite(minDist) ? Math.max(0, 1 - minDist / (maxRgbDist * 0.65)) : 0.4;
  return Math.min(1, 0.55 * exactOverlap + 0.45 * rgbProx);
}

function computeImageSimilarity(itemA, itemB) {
  const attrA = itemA.aiAttributes || {};
  const attrB = itemB.aiAttributes || {};

  const colorSim = computeColorPaletteSimilarity(attrA.dominantColors, attrB.dominantColors);
  const tagSim = jaccardSimilarity(attrA.visualTags || [], attrB.visualTags || []);
  const ocrSim = jaccardSimilarity(attrA.ocrHints || [], attrB.ocrHints || []);

  // Prefer spatial RGB grid signature for uploaded raster photos; SVG byte histogram for SVG samples
  let structuralSim = 0.5;
  if (
    Array.isArray(attrA.imageSignature) &&
    Array.isArray(attrB.imageSignature) &&
    attrA.imageSignature.length > 0 &&
    attrA.imageSignature.length === attrB.imageSignature.length
  ) {
    structuralSim = cosineSimilarity(attrA.imageSignature, attrB.imageSignature);
  } else if (
    attrA.hasImage &&
    attrB.hasImage &&
    attrA.imageMimeType === 'image/svg+xml' &&
    attrB.imageMimeType === 'image/svg+xml' &&
    attrA.byteHistogram?.length &&
    attrB.byteHistogram?.length
  ) {
    structuralSim = cosineSimilarity(attrA.byteHistogram, attrB.byteHistogram);
  }

  const score =
    0.42 * colorSim +
    0.33 * tagSim +
    0.15 * structuralSim +
    0.10 * (attrA.ocrHints?.length && attrB.ocrHints?.length ? ocrSim : tagSim);

  return Number(Math.min(1, Math.max(0, score)).toFixed(4));
}

function computeLocationScore(locationIdA, locationIdB) {
  if (locationIdA === locationIdB) return 1.0;
  const locA = LOCATION_MAP.get(locationIdA);
  const locB = LOCATION_MAP.get(locationIdB);
  if (!locA || !locB) return 0.35;

  const dist = Math.hypot(locA.x - locB.x, locA.y - locB.y);
  const score = Math.exp(-dist / 420);
  return Number(Math.min(1, Math.max(0.05, score)).toFixed(4));
}

function computeTimeScore(lostTimestamp, foundTimestamp) {
  const lostMs = Date.parse(lostTimestamp);
  const foundMs = Date.parse(foundTimestamp);
  if (Number.isNaN(lostMs) || Number.isNaN(foundMs)) return 0.5;

  const diffHours = (foundMs - lostMs) / (1000 * 60 * 60);

  if (diffHours >= 0) {
    if (diffHours <= 4) return 1.0;
    if (diffHours <= 24) return 0.92;
    if (diffHours <= 72) return 0.80;
    return Number(Math.max(0.15, Math.exp(-diffHours / 240)).toFixed(4));
  }

  const beforeHours = Math.abs(diffHours);
  if (beforeHours <= 3) return 0.78;
  if (beforeHours <= 12) return 0.45;
  return Number(Math.max(0.05, 0.35 * Math.exp(-beforeHours / 24)).toFixed(4));
}

/**
 * Computes weighted 4-signal composite confidence for a lost/found candidate pair.
 */
function computeCompositeMatch(lostItem, foundItem) {
  const textScore = computeTextSimilarity(lostItem, foundItem);
  const imageScore = computeImageSimilarity(lostItem, foundItem);
  const locationScore = computeLocationScore(lostItem.locationId, foundItem.locationId);
  const timeScore = computeTimeScore(lostItem.eventTimestamp, foundItem.eventTimestamp);

  const overallScore = Number(
    (
      MATCH_WEIGHTS.text * textScore +
      MATCH_WEIGHTS.image * imageScore +
      MATCH_WEIGHTS.location * locationScore +
      MATCH_WEIGHTS.time * timeScore
    ).toFixed(4)
  );

  const adjustedOverall =
    lostItem.category !== foundItem.category
      ? Number((overallScore * 0.72).toFixed(4))
      : overallScore;

  return {
    overallScore: adjustedOverall,
    textScore,
    imageScore,
    locationScore,
    timeScore,
  };
}

module.exports = {
  jaccardSimilarity,
  cosineSimilarity,
  computeTextSimilarity,
  computeImageSimilarity,
  computeLocationScore,
  computeTimeScore,
  computeCompositeMatch,
};
