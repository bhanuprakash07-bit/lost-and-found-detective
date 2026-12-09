const crypto = require('node:crypto');
const { CAMPUS_LOCATIONS, MAX_HANDOFF_ATTEMPTS } = require('../config');
const { queries } = require('../db');
const { runVisionAgent } = require('./visionAgent');
const { runMatchingAgentForItem } = require('./matchingAgent');
const { generateVerificationQuestions, evaluateVerificationAnswers } = require('./verificationAgent');
const { notifyMatchProposed, scheduleRecoveryHandoff, completeRecovery, dispatchNotification } = require('./recoveryAgent');
const { NotFoundError, ConflictError, ForbiddenError, RateLimitError, AppError } = require('../utils/errors');

const LOCATION_MAP = new Map(CAMPUS_LOCATIONS.map((loc) => [loc.id, loc]));

function logTrace({ traceGroupId, agentName, stage, itemId = null, matchId = null, summary, payload = {} }) {
  return queries.insertTrace({
    id: `trace_${crypto.randomUUID().slice(0, 8)}`,
    traceGroupId,
    agentName,
    stage,
    itemId,
    matchId,
    summary,
    payload,
    createdAt: new Date().toISOString(),
  });
}

function safeEqualSecret(provided, expected) {
  const a = Buffer.from(String(provided || '').trim(), 'utf8');
  const b = Buffer.from(String(expected || '').trim(), 'utf8');
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

/**
 * Executes the 4-agent intake, matching, verification prep, and notification pipeline for a new report.
 * @param {object} input
 */
async function processNewItemReport(input) {
  const traceGroupId = `grp_${crypto.randomUUID().slice(0, 8)}`;
  const location = LOCATION_MAP.get(input.locationId) || CAMPUS_LOCATIONS[0];
  const now = new Date().toISOString();
  const editToken = input.id ? '' : crypto.randomBytes(16).toString('hex');

  const item = queries.insertItem({
    id: input.id || `item_${crypto.randomUUID().slice(0, 8)}`,
    type: input.type,
    title: input.title.trim(),
    category: input.category,
    description: input.description.trim(),
    locationId: location.id,
    locationName: location.name,
    eventTimestamp: input.eventTimestamp || now,
    reporterName: input.reporterName.trim(),
    reporterContact: input.reporterContact.trim(),
    imageData: input.imageData || '',
    privateDetails: input.privateDetails ? input.privateDetails.trim() : '',
    aiAttributes: {},
    status: 'OPEN',
    editToken,
    createdAt: now,
  });

  // Agent 1: Image Intelligence & Attribute Extraction (+ Gemini Embeddings when configured)
  const aiAttributes = await runVisionAgent(item, {
    imagePalette: input.imagePalette,
    imageSignature: input.imageSignature,
  });
  const enrichedItem = queries.updateItemAttributes(item.id, aiAttributes);

  logTrace({
    traceGroupId,
    agentName: 'Vision & Intake Agent',
    stage: 'IMAGE_INTELLIGENCE',
    itemId: enrichedItem.id,
    summary: `Extracted ${aiAttributes.visualTags.length} visual/semantic attributes (${aiAttributes.dominantColors.join(', ')}) via ${aiAttributes.analysisSource}.`,
    payload: {
      dominantColors: aiAttributes.dominantColors,
      brands: aiAttributes.brands,
      visualTags: aiAttributes.visualTags,
      hasImage: aiAttributes.hasImage,
      hasEmbedding: Array.isArray(aiAttributes.embedding),
    },
  });

  // Agent 2: Autonomous Detective Matching
  const discoveredMatches = await runMatchingAgentForItem(enrichedItem);

  logTrace({
    traceGroupId,
    agentName: 'Detective Matching Agent',
    stage: 'MULTIMODAL_MATCHING',
    itemId: enrichedItem.id,
    summary: discoveredMatches.length
      ? `Identified ${discoveredMatches.length} potential match(es); top score ${Math.round(discoveredMatches[0].match.overallScore * 100)}%.`
      : 'Scanned opposite-type reports; no candidates exceeded confidence threshold yet.',
    payload: {
      matchCount: discoveredMatches.length,
      topMatchId: discoveredMatches[0]?.match?.id || null,
    },
  });

  // Agent 3 & 4: Prepare verification questions & notify users for newly proposed matches
  const preparedMatches = [];
  for (const entry of discoveredMatches) {
    let { match, lostItem, foundItem } = entry;
    if (!match.verificationQuestions || match.verificationQuestions.length === 0) {
      const fullLost = queries.getItemById(lostItem.id);
      const fullFound = queries.getItemById(foundItem.id);
      const questions = await generateVerificationQuestions(fullLost, fullFound);
      match = queries.updateMatchVerification(match.id, {
        status: 'VERIFICATION_SENT',
        verificationQuestions: questions,
        verificationAnswers: match.verificationAnswers,
        verificationScore: match.verificationScore,
        verificationFeedback: match.verificationFeedback,
        handoffCode: match.handoffCode,
        handoffLocation: match.handoffLocation,
        handoffAttempts: match.handoffAttempts || 0,
        claimToken: match.claimToken || '',
        updatedAt: new Date().toISOString(),
      });

      queries.updateItemStatus(fullLost.id, 'VERIFICATION_PENDING');
      queries.updateItemStatus(fullFound.id, 'VERIFICATION_PENDING');

      logTrace({
        traceGroupId,
        agentName: 'Verification Agent',
        stage: 'QUESTION_GENERATION',
        itemId: enrichedItem.id,
        matchId: match.id,
        summary: `Generated ${questions.length} ownership verification questions for "${fullFound.title}".`,
        payload: { questionCount: questions.length },
      });

      const notifs = notifyMatchProposed({ match, lostItem: fullLost, foundItem: fullFound });
      logTrace({
        traceGroupId,
        agentName: 'Recovery Coordinator Agent',
        stage: 'USER_NOTIFICATION',
        itemId: enrichedItem.id,
        matchId: match.id,
        summary: `Dispatched ${notifs.length} notifications to ${fullLost.reporterName} and ${fullFound.reporterName}.`,
        payload: { notificationIds: notifs.map((n) => n.id) },
      });
    }
    preparedMatches.push(match);
  }

  return {
    traceGroupId,
    editToken,
    item: enrichedItem,
    matches: preparedMatches,
  };
}

/**
 * Runs an autonomous campus-wide sweep across open lost/found items using lightweight summaries.
 */
async function runAutonomousSweep() {
  const traceGroupId = `sweep_${crypto.randomUUID().slice(0, 8)}`;
  const lostItems = queries.listItemsSummary({ type: 'lost', excludeStatus: 'RECOVERED' });
  const openFoundItems = queries.listItemsSummary({ type: 'found', excludeStatus: 'RECOVERED' });
  let totalMatches = 0;

  for (const lostItem of lostItems) {
    const discovered = await runMatchingAgentForItem(lostItem, openFoundItems, { skipExistingGeminiCheck: true });
    for (const { match, foundItem } of discovered) {
      if (match.status === 'HANDOFF_SCHEDULED') {
        continue;
      }
      totalMatches += 1;
      if (!match.verificationQuestions || match.verificationQuestions.length === 0) {
        const fullLost = queries.getItemById(lostItem.id);
        const fullFound = queries.getItemById(foundItem.id);
        const questions = await generateVerificationQuestions(fullLost, fullFound);
        const updated = queries.updateMatchVerification(match.id, {
          status: 'VERIFICATION_SENT',
          verificationQuestions: questions,
          verificationAnswers: match.verificationAnswers,
          verificationScore: match.verificationScore,
          verificationFeedback: match.verificationFeedback,
          handoffCode: match.handoffCode,
          handoffLocation: match.handoffLocation,
          handoffAttempts: match.handoffAttempts || 0,
          claimToken: match.claimToken || '',
          updatedAt: new Date().toISOString(),
        });
        queries.updateItemStatus(fullLost.id, 'VERIFICATION_PENDING');
        queries.updateItemStatus(fullFound.id, 'VERIFICATION_PENDING');
        notifyMatchProposed({ match: updated, lostItem: fullLost, foundItem: fullFound });
      }
    }
  }

  logTrace({
    traceGroupId,
    agentName: 'Detective Matching Agent',
    stage: 'AUTONOMOUS_SWEEP',
    summary: `Completed campus-wide autonomous sweep across ${lostItems.length} open lost report(s); ${totalMatches} active match(es) evaluated.`,
    payload: { scannedLostCount: lostItems.length, totalMatches },
  });

  return { traceGroupId, scannedLostCount: lostItems.length, totalMatches };
}

/**
 * Evaluates claimant verification answers and issues a private 6-digit handoff code upon success.
 */
async function submitMatchVerification(matchId, answers) {
  const traceGroupId = `ver_${crypto.randomUUID().slice(0, 8)}`;
  const match = queries.getMatchById(matchId);
  if (!match) {
    throw new NotFoundError('Match not found');
  }
  if (match.status === 'RECOVERED') {
    throw new ConflictError('Item has already been recovered');
  }
  if (match.status === 'DISMISSED') {
    throw new ConflictError('Dismissed matches cannot be verified');
  }

  const lostItem = queries.getItemById(match.lostItemId);
  const foundItem = queries.getItemById(match.foundItemId);
  if (!lostItem || !foundItem) {
    throw new NotFoundError('Associated items not found');
  }

  const questions = match.verificationQuestions.length
    ? match.verificationQuestions
    : await generateVerificationQuestions(lostItem, foundItem);

  const evaluation = await evaluateVerificationAnswers(lostItem, foundItem, questions, answers);
  const now = new Date().toISOString();

  if (evaluation.verified) {
    const preHandoff = queries.updateMatchVerification(match.id, {
      status: 'VERIFIED',
      verificationQuestions: questions,
      verificationAnswers: evaluation.answers,
      verificationScore: evaluation.score,
      verificationFeedback: evaluation.feedback,
      handoffCode: match.handoffCode,
      handoffLocation: match.handoffLocation,
      handoffAttempts: 0,
      claimToken: match.claimToken || '',
      updatedAt: now,
    });

    logTrace({
      traceGroupId,
      agentName: 'Verification Agent',
      stage: 'OWNERSHIP_VERIFIED',
      itemId: lostItem.id,
      matchId: match.id,
      summary: `Ownership verified (${Math.round(evaluation.score * 100)}%) for "${lostItem.title}".`,
      payload: { score: evaluation.score },
    });

    const scheduled = scheduleRecoveryHandoff({ match: preHandoff, lostItem, foundItem });

    logTrace({
      traceGroupId,
      agentName: 'Recovery Coordinator Agent',
      stage: 'HANDOFF_SCHEDULED',
      itemId: lostItem.id,
      matchId: match.id,
      summary: `Issued secure 6-digit Handoff Code at ${scheduled.handoffLocation} and notified both parties.`,
      payload: { handoffLocation: scheduled.handoffLocation },
    });

    return scheduled;
  }

  const rejected = queries.updateMatchVerification(match.id, {
    status: 'REJECTED',
    verificationQuestions: questions,
    verificationAnswers: evaluation.answers,
    verificationScore: evaluation.score,
    verificationFeedback: evaluation.feedback,
    handoffCode: '',
    handoffLocation: '',
    handoffAttempts: 0,
    claimToken: '',
    updatedAt: now,
  });

  dispatchNotification({
    recipientName: lostItem.reporterName,
    recipientContact: lostItem.reporterContact,
    itemId: lostItem.id,
    matchId: match.id,
    title: 'Ownership Verification Declined',
    message: `Your verification answers for "${foundItem.title}" scored ${Math.round(evaluation.score * 100)}% and did not match private item details. You may review and retry if needed.`,
    channels: ['in_app'],
  });

  logTrace({
    traceGroupId,
    agentName: 'Verification Agent',
    stage: 'OWNERSHIP_REJECTED',
    itemId: lostItem.id,
    matchId: match.id,
    summary: `Rejected claim (${Math.round(evaluation.score * 100)}%) due to mismatched item details.`,
    payload: { score: evaluation.score },
  });

  return rejected;
}

/**
 * Verifies the 6-digit handoff code with brute-force lockout protection and closes the case.
 */
function confirmMatchRecovery(matchId, providedCode) {
  const traceGroupId = `rec_${crypto.randomUUID().slice(0, 8)}`;
  const match = queries.getMatchById(matchId);
  if (!match) {
    throw new NotFoundError('Match not found');
  }
  if (match.status === 'RECOVERED') {
    throw new ConflictError('Item has already been recovered');
  }
  if (!match.handoffCode) {
    throw new AppError('Match has not passed ownership verification yet', 400);
  }
  if ((match.handoffAttempts || 0) >= MAX_HANDOFF_ATTEMPTS) {
    throw new RateLimitError('Too many invalid handoff code attempts; please re-verify ownership');
  }
  if (!safeEqualSecret(providedCode, match.handoffCode)) {
    const updated = queries.incrementHandoffAttempts(match.id);
    const remaining = Math.max(0, MAX_HANDOFF_ATTEMPTS - (updated.handoffAttempts || 0));
    if (remaining === 0) {
      throw new RateLimitError('Invalid handoff code; maximum attempts exceeded');
    }
    throw new AppError(`Invalid handoff code (${remaining} attempt(s) remaining)`, 400);
  }

  const lostItem = queries.getItemById(match.lostItemId);
  const foundItem = queries.getItemById(match.foundItemId);
  const completed = completeRecovery({ match, lostItem, foundItem });

  logTrace({
    traceGroupId,
    agentName: 'Recovery Coordinator Agent',
    stage: 'ITEM_RECOVERED',
    itemId: lostItem.id,
    matchId: match.id,
    summary: `Confirmed verified Handoff Code. "${lostItem.title}" marked RECOVERED.`,
    payload: { matchId: match.id },
  });

  return completed;
}

function dismissMatch(matchId) {
  const traceGroupId = `dis_${crypto.randomUUID().slice(0, 8)}`;
  const match = queries.getMatchById(matchId);
  if (!match) {
    throw new NotFoundError('Match not found');
  }
  if (match.status === 'RECOVERED') {
    throw new ConflictError('Recovered matches cannot be dismissed');
  }
  const updated = queries.updateMatchVerification(match.id, {
    status: 'DISMISSED',
    verificationQuestions: match.verificationQuestions,
    verificationAnswers: match.verificationAnswers,
    verificationScore: match.verificationScore,
    verificationFeedback: 'Dismissed as not a matching item.',
    handoffCode: '',
    handoffLocation: '',
    handoffAttempts: 0,
    claimToken: '',
    updatedAt: new Date().toISOString(),
  });

  logTrace({
    traceGroupId,
    agentName: 'Detective Matching Agent',
    stage: 'MATCH_DISMISSED',
    matchId: match.id,
    summary: `Match ${match.id} dismissed by user; excluded from future sweeps.`,
  });

  return updated;
}

/**
 * Withdraws an item report (enforcing editToken authorization on user-created items) and restores orphaned partners.
 */
function withdrawItem(itemId, providedEditToken = '') {
  const traceGroupId = `wdr_${crypto.randomUUID().slice(0, 8)}`;
  const existing = queries.getItemById(itemId);
  if (!existing) {
    throw new NotFoundError('Item not found');
  }
  if (existing.editToken && !safeEqualSecret(providedEditToken, existing.editToken)) {
    throw new ForbiddenError('Valid X-Edit-Token header is required to withdraw this report');
  }

  const linkedMatches = queries.listMatchesForItem(itemId);
  const partnerIds = linkedMatches.map((m) => (m.lostItemId === itemId ? m.foundItemId : m.lostItemId));

  const removed = queries.deleteItem(itemId);

  for (const partnerId of new Set(partnerIds)) {
    const partner = queries.getItemById(partnerId);
    if (!partner || partner.status === 'RECOVERED') continue;
    const remainingMatches = queries.listMatchesForItem(partnerId)
      .filter((m) => !['DISMISSED', 'REJECTED'].includes(m.status));
    if (remainingMatches.length === 0 && partner.status !== 'OPEN') {
      queries.updateItemStatus(partnerId, 'OPEN');
    }
  }

  logTrace({
    traceGroupId,
    agentName: 'Vision & Intake Agent',
    stage: 'ITEM_WITHDRAWN',
    summary: `Withdrew ${removed.type} report "${removed.title}" (${removed.id}) and cleared linked matches.`,
    payload: { itemId: removed.id, type: removed.type },
  });

  return removed;
}

/**
 * Starts a lightweight autonomous background sweep loop for live deployments.
 * @param {number} [intervalMs=300000]
 * @returns {() => void} Stop callback.
 */
function startAutonomousScheduler(intervalMs = 300_000) {
  const timer = setInterval(() => {
    runAutonomousSweep().catch(() => {
      // Background sweep errors are non-fatal
    });
  }, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  return () => clearInterval(timer);
}

module.exports = {
  processNewItemReport,
  runAutonomousSweep,
  submitMatchVerification,
  confirmMatchRecovery,
  dismissMatch,
  withdrawItem,
  startAutonomousScheduler,
  logTrace,
};
