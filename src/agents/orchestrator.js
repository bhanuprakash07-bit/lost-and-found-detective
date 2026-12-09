const crypto = require('node:crypto');
const { CAMPUS_LOCATIONS } = require('../config');
const { queries } = require('../db');
const { runVisionAgent } = require('./visionAgent');
const { runMatchingAgentForItem } = require('./matchingAgent');
const { generateVerificationQuestions, evaluateVerificationAnswers } = require('./verificationAgent');
const { notifyMatchProposed, scheduleRecoveryHandoff, completeRecovery, dispatchNotification } = require('./recoveryAgent');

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

async function processNewItemReport(input) {
  const traceGroupId = `grp_${crypto.randomUUID().slice(0, 8)}`;
  const location = LOCATION_MAP.get(input.locationId) || CAMPUS_LOCATIONS[0];
  const now = new Date().toISOString();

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
    createdAt: now,
  });

  // Agent 1: Image Intelligence & Attribute Extraction
  const aiAttributes = await runVisionAgent(item, { imagePalette: input.imagePalette });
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
    },
  });

  // Agent 2: Autonomous Detective Matching
  const discoveredMatches = runMatchingAgentForItem(enrichedItem);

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
      const questions = await generateVerificationQuestions(lostItem, foundItem);
      match = queries.updateMatchVerification(match.id, {
        status: 'VERIFICATION_SENT',
        verificationQuestions: questions,
        verificationAnswers: match.verificationAnswers,
        verificationScore: match.verificationScore,
        verificationFeedback: match.verificationFeedback,
        handoffCode: match.handoffCode,
        handoffLocation: match.handoffLocation,
        updatedAt: new Date().toISOString(),
      });

      queries.updateItemStatus(lostItem.id, 'VERIFICATION_PENDING');
      queries.updateItemStatus(foundItem.id, 'VERIFICATION_PENDING');

      logTrace({
        traceGroupId,
        agentName: 'Verification Agent',
        stage: 'QUESTION_GENERATION',
        itemId: enrichedItem.id,
        matchId: match.id,
        summary: `Generated ${questions.length} ownership verification questions for "${foundItem.title}".`,
        payload: { questionCount: questions.length },
      });

      const notifs = notifyMatchProposed({ match, lostItem, foundItem });
      logTrace({
        traceGroupId,
        agentName: 'Recovery Coordinator Agent',
        stage: 'USER_NOTIFICATION',
        itemId: enrichedItem.id,
        matchId: match.id,
        summary: `Dispatched ${notifs.length} notifications to ${lostItem.reporterName} and ${foundItem.reporterName}.`,
        payload: { notificationIds: notifs.map((n) => n.id) },
      });
    }
    preparedMatches.push(match);
  }

  return {
    traceGroupId,
    item: enrichedItem,
    matches: preparedMatches,
  };
}

async function runAutonomousSweep() {
  const traceGroupId = `sweep_${crypto.randomUUID().slice(0, 8)}`;
  const lostItems = queries.listItems({ type: 'lost' }).filter((i) => i.status !== 'RECOVERED');
  let totalMatches = 0;

  for (const lostItem of lostItems) {
    const discovered = runMatchingAgentForItem(lostItem);
    for (const { match, foundItem } of discovered) {
      totalMatches += 1;
      if (!match.verificationQuestions || match.verificationQuestions.length === 0) {
        const questions = await generateVerificationQuestions(lostItem, foundItem);
        const updated = queries.updateMatchVerification(match.id, {
          status: 'VERIFICATION_SENT',
          verificationQuestions: questions,
          verificationAnswers: match.verificationAnswers,
          verificationScore: match.verificationScore,
          verificationFeedback: match.verificationFeedback,
          handoffCode: match.handoffCode,
          handoffLocation: match.handoffLocation,
          updatedAt: new Date().toISOString(),
        });
        queries.updateItemStatus(lostItem.id, 'VERIFICATION_PENDING');
        queries.updateItemStatus(foundItem.id, 'VERIFICATION_PENDING');
        notifyMatchProposed({ match: updated, lostItem, foundItem });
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

async function submitMatchVerification(matchId, answers) {
  const traceGroupId = `ver_${crypto.randomUUID().slice(0, 8)}`;
  const match = queries.getMatchById(matchId);
  if (!match) {
    throw new Error('Match not found');
  }
  const lostItem = queries.getItemById(match.lostItemId);
  const foundItem = queries.getItemById(match.foundItemId);
  if (!lostItem || !foundItem) {
    throw new Error('Associated items not found');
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
      summary: `Issued Handoff Code ${scheduled.handoffCode} at ${scheduled.handoffLocation} and notified both parties.`,
      payload: { handoffCode: scheduled.handoffCode, handoffLocation: scheduled.handoffLocation },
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

function confirmMatchRecovery(matchId, providedCode) {
  const traceGroupId = `rec_${crypto.randomUUID().slice(0, 8)}`;
  const match = queries.getMatchById(matchId);
  if (!match) {
    throw new Error('Match not found');
  }
  if (!match.handoffCode) {
    throw new Error('Match has not passed ownership verification yet');
  }
  if (String(providedCode).trim() !== String(match.handoffCode).trim()) {
    throw new Error('Invalid handoff code');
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
    summary: `Confirmed Handoff Code ${match.handoffCode}. "${lostItem.title}" marked RECOVERED.`,
    payload: { handoffCode: match.handoffCode },
  });

  return completed;
}

function dismissMatch(matchId) {
  const traceGroupId = `dis_${crypto.randomUUID().slice(0, 8)}`;
  const match = queries.getMatchById(matchId);
  if (!match) {
    throw new Error('Match not found');
  }
  const updated = queries.updateMatchVerification(match.id, {
    status: 'DISMISSED',
    verificationQuestions: match.verificationQuestions,
    verificationAnswers: match.verificationAnswers,
    verificationScore: match.verificationScore,
    verificationFeedback: 'Dismissed as not a matching item.',
    handoffCode: '',
    handoffLocation: '',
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

function withdrawItem(itemId) {
  const traceGroupId = `wdr_${crypto.randomUUID().slice(0, 8)}`;
  const removed = queries.deleteItem(itemId);
  if (!removed) {
    throw new Error('Item not found');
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

module.exports = {
  processNewItemReport,
  runAutonomousSweep,
  submitMatchVerification,
  confirmMatchRecovery,
  dismissMatch,
  withdrawItem,
  logTrace,
};
