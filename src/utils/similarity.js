const { CAMPUS_LOCATIONS, MATCH_WEIGHTS } = require('../config');
const { COLOR_PALETTE, tokenize } = require('./imageAnalysis');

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

function computeTextSimilarity(itemA, itemB) {
  const tokensA = tokenize(`${itemA.title} ${itemA.description}`);
  const tokensB = tokenize(`${itemB.title} ${itemB.description}`);

  const unigramJaccard = jaccardSimilarity(tokensA, tokensB);
  const bigramJaccard = jaccardSimilarity(getBigrams(tokensA), getBigrams(tokensB));

  // Category alignment plays an important structural role
  const sameCategory = itemA.category === itemB.category ? 1 : 0;

  // Brand alignment
  const brandsA = itemA.aiAttributes?.brands || [];
  const brandsB = itemB.aiAttributes?.brands || [];
  const brandOverlap = brandsA.length && brandsB.length ? jaccardSimilarity(brandsA, brandsB) : 0;

  // Keyword overlap including OCR hints
  const kwA = itemA.aiAttributes?.keywords || tokensA;
  const kwB = itemB.aiAttributes?.keywords || tokensB;
  const kwOverlap = jaccardSimilarity(kwA, kwB);

  const raw =
    0.34 * unigramJaccard +
    0.16 * bigramJaccard +
    0.22 * kwOverlap +
    0.18 * sameCategory +
    0.10 * brandOverlap;

  // Boost slightly when core title tokens strongly overlap
  const titleOverlap = jaccardSimilarity(tokenize(itemA.title), tokenize(itemB.title));
  const blended = Math.min(1, raw + 0.18 * titleOverlap);
  return Number(blended.toFixed(4));
}

function computeColorPaletteSimilarity(colorsA = [], colorsB = []) {
  if (!colorsA.length || !colorsB.length) return 0.4;
  const exactOverlap = jaccardSimilarity(colorsA, colorsB);

  // Soft RGB distance between best matching color pair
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

  let histSim = 0.5;
  if (attrA.hasImage && attrB.hasImage && attrA.byteHistogram?.length && attrB.byteHistogram?.length) {
    histSim = cosineSimilarity(attrA.byteHistogram, attrB.byteHistogram);
  }

  const score =
    0.42 * colorSim +
    0.33 * tagSim +
    0.15 * histSim +
    0.10 * (attrA.ocrHints?.length && attrB.ocrHints?.length ? ocrSim : tagSim);

  return Number(Math.min(1, Math.max(0, score)).toFixed(4));
}

function computeLocationScore(locationIdA, locationIdB) {
  if (locationIdA === locationIdB) return 1.0;
  const locA = LOCATION_MAP.get(locationIdA);
  const locB = LOCATION_MAP.get(locationIdB);
  if (!locA || !locB) return 0.35;

  const dist = Math.hypot(locA.x - locB.x, locA.y - locB.y);
  // 420m decay constant -> adjacent buildings ~0.65-0.80, opposite ends ~0.22
  const score = Math.exp(-dist / 420);
  return Number(Math.min(1, Math.max(0.05, score)).toFixed(4));
}

function computeTimeScore(lostTimestamp, foundTimestamp) {
  const lostMs = Date.parse(lostTimestamp);
  const foundMs = Date.parse(foundTimestamp);
  if (Number.isNaN(lostMs) || Number.isNaN(foundMs)) return 0.5;

  const diffHours = (foundMs - lostMs) / (1000 * 60 * 60);

  // Ideal: found within 0 to 72 hours AFTER lost
  if (diffHours >= 0) {
    if (diffHours <= 4) return 1.0;
    if (diffHours <= 24) return 0.92;
    if (diffHours <= 72) return 0.80;
    // Decay over weeks
    return Number(Math.max(0.15, Math.exp(-diffHours / 240)).toFixed(4));
  }

  // Found slightly before reported lost time (user memory/clock inaccuracy up to 3h)
  const beforeHours = Math.abs(diffHours);
  if (beforeHours <= 3) return 0.78;
  if (beforeHours <= 12) return 0.45;
  // Found days before item was even lost -> implausible
  return Number(Math.max(0.05, 0.35 * Math.exp(-beforeHours / 24)).toFixed(4));
}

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

  // Category mismatch penalty unless overall text+image is extraordinarily high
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
