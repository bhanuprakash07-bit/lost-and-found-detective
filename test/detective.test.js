const test = require('node:test');
const assert = require('node:assert/strict');

const { startServer } = require('../server');
const { closeDb } = require('../src/db');
const { analyzeItemLocally } = require('../src/utils/imageAnalysis');
const { computeCompositeMatch } = require('../src/utils/similarity');
const { SAMPLE_IMAGES } = require('../src/seed');

test('Image Intelligence extracts colors, brands, and visual tags from SVG and text', () => {
  const attrs = analyzeItemLocally({
    title: 'Navy Leather Bifold Wallet',
    category: 'Wallet',
    description: 'Dark navy blue leather wallet dropped near Student Union',
    privateDetails: 'Green gym pass inside',
    imageData: SAMPLE_IMAGES.wallet,
  });

  assert.equal(attrs.hasImage, true);
  assert.ok(attrs.dominantColors.includes('navy'));
  assert.ok(attrs.materials.includes('leather'));
  assert.ok(attrs.visualTags.includes('wallet'));
  assert.equal(attrs.byteHistogram.length, 16);
});

test('Composite matcher scores plausible same-item pair higher than unrelated pair', () => {
  const lostLaptop = {
    type: 'lost',
    title: 'Apple MacBook Pro Silver',
    category: 'Electronics',
    description: 'Silver Apple laptop with space sticker',
    locationId: 'main-library',
    eventTimestamp: '2026-12-09T08:00:00Z',
    aiAttributes: analyzeItemLocally({
      title: 'Apple MacBook Pro Silver',
      category: 'Electronics',
      description: 'Silver Apple laptop with space sticker',
      imageData: SAMPLE_IMAGES.macbook,
    }),
  };

  const foundLaptop = {
    type: 'found',
    title: 'Silver Apple Laptop',
    category: 'Electronics',
    description: 'Found silver aluminum Apple laptop in library',
    locationId: 'main-library',
    eventTimestamp: '2026-12-09T10:00:00Z',
    aiAttributes: analyzeItemLocally({
      title: 'Silver Apple Laptop',
      category: 'Electronics',
      description: 'Found silver aluminum Apple laptop in library',
      imageData: SAMPLE_IMAGES.macbook,
    }),
  };

  const unrelatedWallet = {
    type: 'found',
    title: 'Red Plastic Lunchbox',
    category: 'Other',
    description: 'Red container found at sports complex',
    locationId: 'sports-complex',
    eventTimestamp: '2026-12-01T08:00:00Z',
    aiAttributes: analyzeItemLocally({
      title: 'Red Plastic Lunchbox',
      category: 'Other',
      description: 'Red container found at sports complex',
    }),
  };

  const goodScore = computeCompositeMatch(lostLaptop, foundLaptop);
  const badScore = computeCompositeMatch(lostLaptop, unrelatedWallet);

  assert.ok(goodScore.overallScore >= 0.7, `Expected >= 0.7, got ${goodScore.overallScore}`);
  assert.ok(goodScore.overallScore > badScore.overallScore + 0.35);
});

test('End-to-end multi-agent workflow: report -> match -> verify -> handoff -> recover', async () => {
  const server = await startServer({ port: 0, autoSeed: false, dbPath: ':memory:' });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Report a lost Sony headphones item
    const lostRes = await fetch(`${baseUrl}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'lost',
        title: 'Sony WH-1000XM5 Black Headphones',
        category: 'Electronics',
        description: 'Black Sony wireless headphones in charcoal zip case left in auditorium row G',
        locationId: 'auditorium',
        eventTimestamp: '2026-12-09T09:00:00Z',
        reporterName: 'Liam Chen',
        reporterContact: 'liam@campus.edu',
        imageData: SAMPLE_IMAGES.headphones,
      }),
    });
    assert.equal(lostRes.status, 201);
    const lostData = await lostRes.json();
    assert.equal(lostData.matches.length, 0);

    // 2. Report matching found headphones with secret detail
    const foundRes = await fetch(`${baseUrl}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'found',
        title: 'Black Sony Wireless Headphones',
        category: 'Electronics',
        description: 'Found black Sony over-ear headphones in charcoal fabric case near row G',
        privateDetails: 'Contains braided USB-C cable and gold airplane adapter inside pocket',
        locationId: 'auditorium',
        eventTimestamp: '2026-12-09T10:30:00Z',
        reporterName: 'Usher Staff',
        reporterContact: 'auditorium@campus.edu',
        imageData: SAMPLE_IMAGES.headphones,
      }),
    });
    assert.equal(foundRes.status, 201);
    const foundData = await foundRes.json();
    assert.equal(foundData.matches.length, 1);

    const match = foundData.matches[0];
    assert.equal(match.status, 'VERIFICATION_SENT');
    assert.ok(match.verificationQuestions.length >= 2);

    // 3. Ensure privateDetails is redacted on dashboard
    const dashRes = await fetch(`${baseUrl}/api/dashboard`);
    const dash = await dashRes.json();
    const foundPublic = dash.items.find((i) => i.id === foundData.item.id);
    assert.equal(foundPublic.privateDetails, undefined);
    assert.equal(foundPublic.hasPrivateDetails, true);
    assert.ok(dash.notifications.length >= 2);
    assert.ok(dash.traces.length >= 4);

    // 4. Reject bogus verification answers
    const badVerifyRes = await fetch(`${baseUrl}/api/matches/${match.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: ['nothing', 'no', 'maybe'],
      }),
    });
    const badVerify = await badVerifyRes.json();
    assert.equal(badVerify.match.status, 'REJECTED');

    // 5. Verify with accurate owner answers
    const goodVerifyRes = await fetch(`${baseUrl}/api/matches/${match.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: [
          'Braided USB-C cable and gold airplane adapter inside the zip case pocket',
          'Charcoal fabric zip case',
          'Row G in Main Auditorium around 9am',
        ],
      }),
    });
    const goodVerify = await goodVerifyRes.json();
    assert.equal(goodVerify.match.status, 'HANDOFF_SCHEDULED');
    assert.match(goodVerify.match.handoffCode, /^\d{6}$/);

    // 6. Reject wrong handoff code
    const wrongCodeRes = await fetch(`${baseUrl}/api/matches/${match.id}/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handoffCode: '000000' }),
    });
    assert.equal(wrongCodeRes.status, 400);

    // 7. Complete recovery with valid handoff code
    const recoverRes = await fetch(`${baseUrl}/api/matches/${match.id}/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handoffCode: goodVerify.match.handoffCode }),
    });
    assert.equal(recoverRes.status, 200);
    const recoverData = await recoverRes.json();
    assert.equal(recoverData.match.status, 'RECOVERED');
  } finally {
    server.close();
    closeDb();
  }
});

test('Security headers and strict input validation are enforced', async () => {
  const server = await startServer({ port: 0, autoSeed: false, dbPath: ':memory:' });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    assert.ok(healthRes.headers.get('content-security-policy')?.includes("default-src 'self'"));

    const invalidCategoryRes = await fetch(`${baseUrl}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'lost',
        title: 'Test Item',
        category: 'InvalidCategory',
        description: 'Some description',
        reporterName: 'Tester',
        reporterContact: 'tester@campus.edu',
      }),
    });
    assert.equal(invalidCategoryRes.status, 400);

    const invalidImageRes = await fetch(`${baseUrl}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'lost',
        title: 'Test Item',
        category: 'Wallet',
        description: 'Some description',
        reporterName: 'Tester',
        reporterContact: 'tester@campus.edu',
        imageData: 'javascript:alert(1)',
      }),
    });
    assert.equal(invalidImageRes.status, 400);

    const invalidPaletteRes = await fetch(`${baseUrl}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'lost',
        title: 'Test Item',
        category: 'Wallet',
        description: 'Some description',
        reporterName: 'Tester',
        reporterContact: 'tester@campus.edu',
        imagePalette: ['neon-invalid'],
      }),
    });
    assert.equal(invalidPaletteRes.status, 400);
  } finally {
    server.close();
    closeDb();
  }
});

test('Privacy guard, match dismissal, report withdrawal, and read-all notifications work', async () => {
  const server = await startServer({ port: 0, autoSeed: false, dbPath: ':memory:' });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const lostRes = await fetch(`${baseUrl}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'lost',
        title: 'Black Backpack',
        category: 'Bag',
        description: 'Black backpack lost near Main Library',
        locationId: 'main-library',
        eventTimestamp: '2026-12-09T08:00:00Z',
        reporterName: 'Sam',
        reporterContact: 'sam@campus.edu',
      }),
    });
    assert.equal(lostRes.status, 201);
    const lost = await lostRes.json();

    const foundRes = await fetch(`${baseUrl}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'found',
        title: 'Black Backpack',
        category: 'Bag',
        description: 'Found black backpack near Main Library',
        privateDetails: 'Contains pink nike notebook inside front pocket',
        locationId: 'main-library',
        eventTimestamp: '2026-12-09T09:00:00Z',
        reporterName: 'Alex',
        reporterContact: 'alex@campus.edu',
        imagePalette: ['black'],
      }),
    });
    assert.equal(foundRes.status, 201);
    const found = await foundRes.json();

    // Verify privateDetails colors/brands did NOT leak into public visualTags
    assert.equal(found.item.aiAttributes.visualTags.includes('pink'), false);
    assert.equal(found.item.aiAttributes.visualTags.includes('nike'), false);
    assert.equal(found.matches.length, 1);

    // Dismiss match and ensure sweep preserves dismissal
    const dismissRes = await fetch(`${baseUrl}/api/matches/${found.matches[0].id}/dismiss`, {
      method: 'POST',
    });
    assert.equal(dismissRes.status, 200);
    const dismissed = await dismissRes.json();
    assert.equal(dismissed.match.status, 'DISMISSED');

    await fetch(`${baseUrl}/api/sweep`, { method: 'POST' });
    const dashAfterSweep = await (await fetch(`${baseUrl}/api/dashboard`)).json();
    assert.equal(dashAfterSweep.matches[0].status, 'DISMISSED');
    assert.equal(dashAfterSweep.stats.activeMatches, 0);

    // Mark all notifications read
    const readAllRes = await fetch(`${baseUrl}/api/notifications/read-all`, { method: 'POST' });
    assert.equal(readAllRes.status, 200);
    const dashAfterReadAll = await (await fetch(`${baseUrl}/api/dashboard`)).json();
    assert.equal(dashAfterReadAll.stats.unreadNotifications, 0);

    // Withdraw lost report and ensure match cascades
    const withdrawRes = await fetch(`${baseUrl}/api/items/${lost.item.id}`, { method: 'DELETE' });
    assert.equal(withdrawRes.status, 200);
    const dashFinal = await (await fetch(`${baseUrl}/api/dashboard`)).json();
    assert.equal(dashFinal.items.length, 1);
    assert.equal(dashFinal.matches.length, 0);
  } finally {
    server.close();
    closeDb();
  }
});
