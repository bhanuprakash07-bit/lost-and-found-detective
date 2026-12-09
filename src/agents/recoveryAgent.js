const crypto = require('node:crypto');
const { CAMPUS_LOCATIONS } = require('../config');
const { queries } = require('../db');

const LOCATION_MAP = new Map(CAMPUS_LOCATIONS.map((loc) => [loc.id, loc]));

function generateHandoffCode() {
  return String(crypto.randomInt(100000, 999999));
}

function generateClaimToken() {
  return crypto.randomBytes(16).toString('hex');
}

function getSafeHandoffLocationDetails(foundItem) {
  const loc = LOCATION_MAP.get(foundItem.locationId);
  if (!loc) {
    return {
      desk: 'Central Campus Lost & Found Desk',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Campus+Lost+and+Found',
    };
  }
  return {
    desk: loc.desk,
    mapsUrl: `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`,
  };
}

function getSafeHandoffLocation(foundItem) {
  return getSafeHandoffLocationDetails(foundItem).desk;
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
  const claimToken = generateClaimToken();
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
    handoffAttempts: 0,
    claimToken,
    updatedAt: now,
  });

  queries.updateItemStatus(lostItem.id, 'HANDOFF_SCHEDULED');
  queries.updateItemStatus(foundItem.id, 'HANDOFF_SCHEDULED');

  // Do NOT embed raw 6-digit handoffCode into the public notification feed
  dispatchNotification({
    recipientName: lostItem.reporterName,
    recipientContact: lostItem.reporterContact,
    itemId: lostItem.id,
    matchId: match.id,
    title: 'Ownership Verified! Pickup Authorized',
    message: `Your claim for "${foundItem.title}" is verified! Collect your item at ${handoffLocation} using your private 6-digit Pickup Code.`,
    channels: ['in_app', 'email_sim', 'sms_sim'],
  });

  dispatchNotification({
    recipientName: foundItem.reporterName,
    recipientContact: foundItem.reporterContact,
    itemId: foundItem.id,
    matchId: match.id,
    title: 'Handoff Authorized for Verified Owner',
    message: `${lostItem.reporterName} passed ownership verification for "${foundItem.title}". Please confirm handoff at ${handoffLocation} once they present their 6-digit code.`,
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
    handoffAttempts: match.handoffAttempts || 0,
    claimToken: match.claimToken || '',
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
  getSafeHandoffLocationDetails,
  notifyMatchProposed,
  scheduleRecoveryHandoff,
  completeRecovery,
  dispatchNotification,
};
