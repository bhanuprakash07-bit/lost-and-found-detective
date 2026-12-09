const crypto = require('node:crypto');
const { CAMPUS_LOCATIONS } = require('../config');
const { queries } = require('../db');

const LOCATION_MAP = new Map(CAMPUS_LOCATIONS.map((loc) => [loc.id, loc]));

function generateHandoffCode() {
  return String(crypto.randomInt(100000, 999999));
}

function getSafeHandoffLocation(foundItem) {
  const loc = LOCATION_MAP.get(foundItem.locationId);
  return loc ? loc.desk : 'Central Campus Lost & Found Desk';
}

function dispatchNotification({ recipientName, recipientContact, itemId, matchId, title, message, channels = ['in_app', 'email_sim'] }) {
  const created = [];
  const now = new Date().toISOString();
  for (const channel of channels) {
    created.push(
      queries.insertNotification({
        id: `notif_${crypto.randomUUID().slice(0, 8)}`,
        recipientName,
        recipientContact,
        itemId,
        matchId,
        channel,
        title,
        message,
        isRead: false,
        createdAt: now,
      })
    );
  }
  return created;
}

function notifyMatchProposed({ match, lostItem, foundItem }) {
  const pct = Math.round(match.overallScore * 100);
  const ownerNotifs = dispatchNotification({
    recipientName: lostItem.reporterName,
    recipientContact: lostItem.reporterContact,
    itemId: lostItem.id,
    matchId: match.id,
    title: `Potential Match Found (${pct}% confidence)`,
    message: `Detective AI matched your lost "${lostItem.title}" with a found "${foundItem.title}" near ${foundItem.locationName}. Answer ownership verification questions to unlock pickup.`,
  });

  const finderNotifs = dispatchNotification({
    recipientName: foundItem.reporterName,
    recipientContact: foundItem.reporterContact,
    itemId: foundItem.id,
    matchId: match.id,
    title: `Owner Lead Identified (${pct}% confidence)`,
    message: `A matching lost report ("${lostItem.title}") was linked to the "${foundItem.title}" you found. Ownership verification has been initiated automatically.`,
    channels: ['in_app'],
  });

  return [...ownerNotifs, ...finderNotifs];
}

function scheduleRecoveryHandoff({ match, lostItem, foundItem }) {
  const handoffCode = generateHandoffCode();
  const handoffLocation = getSafeHandoffLocation(foundItem);
  const now = new Date().toISOString();

  const updatedMatch = queries.updateMatchVerification(match.id, {
    status: 'HANDOFF_SCHEDULED',
    verificationQuestions: match.verificationQuestions,
    verificationAnswers: match.verificationAnswers,
    verificationScore: match.verificationScore,
    verificationFeedback: match.verificationFeedback,
    handoffCode,
    handoffLocation,
    updatedAt: now,
  });

  queries.updateItemStatus(lostItem.id, 'HANDOFF_SCHEDULED');
  queries.updateItemStatus(foundItem.id, 'HANDOFF_SCHEDULED');

  dispatchNotification({
    recipientName: lostItem.reporterName,
    recipientContact: lostItem.reporterContact,
    itemId: lostItem.id,
    matchId: match.id,
    title: `Ownership Verified! Pickup Code: ${handoffCode}`,
    message: `Your claim for "${foundItem.title}" is verified! Collect your item at ${handoffLocation} using Handoff Code ${handoffCode}.`,
    channels: ['in_app', 'email_sim', 'sms_sim'],
  });

  dispatchNotification({
    recipientName: foundItem.reporterName,
    recipientContact: foundItem.reporterContact,
    itemId: foundItem.id,
    matchId: match.id,
    title: `Handoff Authorized (${handoffCode})`,
    message: `${lostItem.reporterName} passed ownership verification for "${foundItem.title}". Please confirm deposit/handoff at ${handoffLocation} with code ${handoffCode}.`,
    channels: ['in_app', 'email_sim'],
  });

  return updatedMatch;
}

function completeRecovery({ match, lostItem, foundItem }) {
  const now = new Date().toISOString();
  const updatedMatch = queries.updateMatchVerification(match.id, {
    status: 'RECOVERED',
    verificationQuestions: match.verificationQuestions,
    verificationAnswers: match.verificationAnswers,
    verificationScore: match.verificationScore,
    verificationFeedback: match.verificationFeedback,
    handoffCode: match.handoffCode,
    handoffLocation: match.handoffLocation,
    updatedAt: now,
  });

  queries.updateItemStatus(lostItem.id, 'RECOVERED');
  queries.updateItemStatus(foundItem.id, 'RECOVERED');

  dispatchNotification({
    recipientName: lostItem.reporterName,
    recipientContact: lostItem.reporterContact,
    itemId: lostItem.id,
    matchId: match.id,
    title: `Item Recovered: ${lostItem.title}`,
    message: `Case closed! "${lostItem.title}" has been marked as safely returned to ${lostItem.reporterName}.`,
    channels: ['in_app'],
  });

  return updatedMatch;
}

module.exports = {
  notifyMatchProposed,
  scheduleRecoveryHandoff,
  completeRecovery,
  dispatchNotification,
};
