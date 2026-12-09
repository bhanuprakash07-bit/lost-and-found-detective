const crypto = require('node:crypto');
const { MATCH_THRESHOLD } = require('../config');
const { queries } = require('../db');
const { computeCompositeMatch } = require('../utils/similarity');

function buildMatchExplanation(lostItem, foundItem, scores) {
  const reasons = [];
  if (scores.textScore >= 0.5) {
    reasons.push(`strong description/category overlap (${Math.round(scores.textScore * 100)}%)`);
  } else if (scores.textScore >= 0.3) {
    reasons.push(`moderate description similarity (${Math.round(scores.textScore * 100)}%)`);
  }

  if (scores.imageScore >= 0.55) {
    reasons.push(`visual/color palette alignment (${Math.round(scores.imageScore * 100)}%)`);
  }

  if (scores.locationScore >= 0.85) {
    reasons.push(`same or adjacent campus zone (${lostItem.locationName} / ${foundItem.locationName})`);
  } else if (scores.locationScore >= 0.55) {
    reasons.push(`nearby campus proximity (${lostItem.locationName} -> ${foundItem.locationName})`);
  }

  if (scores.timeScore >= 0.8) {
    reasons.push('consistent lost-to-found timeline');
  }

  if (reasons.length === 0) {
    reasons.push('multi-signal candidate correlation above threshold');
  }

  return `Detected ${Math.round(scores.overallScore * 100)}% composite confidence based on ${reasons.join(', ')}.`;
}

function runMatchingAgentForItem(targetItem) {
  const oppositeType = targetItem.type === 'lost' ? 'found' : 'lost';
  const candidates = queries
    .listItems({ type: oppositeType })
    .filter((item) => item.status !== 'RECOVERED');

  const discoveredMatches = [];

  for (const candidate of candidates) {
    const lostItem = targetItem.type === 'lost' ? targetItem : candidate;
    const foundItem = targetItem.type === 'found' ? targetItem : candidate;

    const scores = computeCompositeMatch(lostItem, foundItem);
    if (scores.overallScore < MATCH_THRESHOLD) {
      continue;
    }

    const now = new Date().toISOString();
    const explanation = buildMatchExplanation(lostItem, foundItem, scores);

    const savedMatch = queries.upsertMatch({
      id: `match_${crypto.randomUUID().slice(0, 8)}`,
      lostItemId: lostItem.id,
      foundItemId: foundItem.id,
      ...scores,
      explanation,
      status: 'PROPOSED',
      createdAt: now,
      updatedAt: now,
    });

    if (savedMatch.status === 'DISMISSED') {
      continue;
    }

    if (lostItem.status === 'OPEN') {
      queries.updateItemStatus(lostItem.id, 'MATCH_PROPOSED');
    }
    if (foundItem.status === 'OPEN') {
      queries.updateItemStatus(foundItem.id, 'MATCH_PROPOSED');
    }

    discoveredMatches.push({ match: savedMatch, lostItem, foundItem });
  }

  discoveredMatches.sort((a, b) => b.match.overallScore - a.match.overallScore);
  return discoveredMatches;
}

module.exports = { runMatchingAgentForItem, buildMatchExplanation };
