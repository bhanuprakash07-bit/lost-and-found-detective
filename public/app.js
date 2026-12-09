const state = {
  meta: null,
  dashboard: null,
  role: 'demo',
  itemFilter: 'all',
  catalogSearch: '',
  catalogCategory: 'all',
  catalogLocation: 'all',
  notifFilter: 'all',
  selectedMapZone: null,
  uploadedImageData: '',
  uploadedPalette: [],
  uploadedSignature: [],
  unlockedHandoffs: loadSessionJson('lfd_unlocked_handoffs'),
  editTokens: loadSessionJson('lfd_edit_tokens'),
};

function loadSessionJson(key) {
  try {
    return JSON.parse(sessionStorage.getItem(key) || '{}');
  } catch {
    return {};
  }
}

function saveSessionEntry(storageKey, stateBucket, id, value) {
  if (!id || !value) return;
  stateBucket[id] = value;
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(stateBucket));
  } catch {
    // Ignore storage quota errors
  }
}

function closestPaletteColor(r, g, b) {
  const palette = state.meta?.colorPalette || {};
  let best = 'gray';
  let minD = Infinity;
  for (const [name, ref] of Object.entries(palette)) {
    const d = Math.hypot(r - ref[0], g - ref[1], b - ref[2]);
    if (d < minD) {
      minD = d;
      best = name;
    }
  }
  return best;
}

function computeSpatialSignature(pixels, width, height) {
  const grid = 4;
  const sig = [];
  const cellW = Math.max(1, Math.floor(width / grid));
  const cellH = Math.max(1, Math.floor(height / grid));

  for (let gy = 0; gy < grid; gy += 1) {
    for (let gx = 0; gx < grid; gx += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      const startY = gy * cellH;
      const endY = Math.min(height, startY + cellH);
      const startX = gx * cellW;
      const endX = Math.min(width, startX + cellW);
      for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
          const idx = (y * width + x) * 4;
          rSum += pixels[idx];
          gSum += pixels[idx + 1];
          bSum += pixels[idx + 2];
          count += 1;
        }
      }
      const denom = Math.max(1, count * 255);
      sig.push(
        Number((rSum / denom).toFixed(4)),
        Number((gSum / denom).toFixed(4)),
        Number((bSum / denom).toFixed(4))
      );
    }
  }
  return sig;
}

function processUploadedImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      if (file.type === 'image/svg+xml' || rawUrl.startsWith('data:image/svg+xml')) {
        reject(new Error('Please upload a PNG, JPEG, or WebP photo.'));
        return;
      }
      const img = new Image();
      img.onload = () => {
        const maxDim = 640;
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round((img.width || 1) * scale));
        const h = Math.max(1, Math.round((img.height || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        // Single-canvas quantized palette + 4x4 spatial RGB signature
        const pixels = ctx.getImageData(0, 0, w, h).data;
        const step = Math.max(1, Math.floor((w * h) / 2000));
        const counts = new Map();
        for (let px = 0; px < w * h; px += step) {
          const i = px * 4;
          if (pixels[i + 3] < 128) continue;
          const name = closestPaletteColor(pixels[i], pixels[i + 1], pixels[i + 2]);
          counts.set(name, (counts.get(name) || 0) + 1);
        }
        const palette = [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([name]) => name);
        const signature = computeSpatialSignature(pixels, w, h);

        const compressedUrl = file.size > 200 * 1024 ? canvas.toDataURL('image/jpeg', 0.82) : rawUrl;
        resolve({ dataUrl: compressedUrl, palette, signature });
      };
      img.onerror = () => resolve({ dataUrl: rawUrl, palette: [], signature: [] });
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let toastTimer = null;
function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeMapsUrl(url) {
  return typeof url === 'string' && url.startsWith('https://www.google.com/maps/');
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function toDatetimeLocalValue(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function api(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  const res = await fetch(path, { ...options, headers });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

function switchTab(tabName, { focusTab = false } = {}) {
  $$('.tab').forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
    btn.setAttribute('tabindex', isActive ? '0' : '-1');
    if (isActive && focusTab) btn.focus();
  });
  $$('.tab-panel').forEach((panel) => {
    const isActive = panel.id === `tab-${tabName}`;
    panel.classList.toggle('active', isActive);
    panel.hidden = !isActive;
  });
}

function renderDashboard() {
  const d = state.dashboard;
  if (!d) return;

  $('#engineBadge').textContent =
    d.engineMode === 'gemini-multimodal' ? 'Engine: Gemini Multimodal AI' : 'Engine: Local Detective AI';
  $('#statLost').textContent = d.stats.lostCount;
  $('#statFound').textContent = d.stats.foundCount;
  $('#statMatches').textContent = d.stats.activeMatches;
  $('#statVerified').textContent = `${d.stats.verifiedCount} / ${d.stats.recoveredCount}`;
  $('#badgeMatches').textContent = d.matches.length;
  $('#badgeNotifs').textContent = d.stats.unreadNotifications;

  renderMatches();
  renderItems();
  renderCampusMap();
  renderNotifications();
  renderTraces();
}

function renderMatches() {
  const container = $('#matchesList');
  const matches = state.dashboard?.matches || [];

  if (matches.length === 0) {
    container.innerHTML = `<div class="card"><p class="muted">No candidate matches yet. Submit a lost/found report or run a Detective Sweep.</p></div>`;
    return;
  }

  container.innerHTML = matches
    .map((m) => {
      const lost = m.lostItem || {};
      const found = m.foundItem || {};
      const pct = Math.round(m.overallScore * 100);
      const unlocked = state.unlockedHandoffs[m.id];

      let actionBtn = '';
      if (m.status === 'PROPOSED' || m.status === 'VERIFICATION_SENT' || m.status === 'REJECTED') {
        const verifyBtn = state.role === 'finder' || state.role === 'desk'
          ? ''
          : `<button type="button" class="btn btn-primary" data-verify-id="${escapeHtml(m.id)}">Answer Verification Questions</button>`;
        const dismissBtn = `<button type="button" class="btn btn-ghost btn-xs" data-dismiss-id="${escapeHtml(m.id)}">Not My Item</button>`;
        actionBtn = `<div class="flex-row">${verifyBtn}${dismissBtn}</div>`;
      } else if (m.status === 'HANDOFF_SCHEDULED') {
        actionBtn = `<button type="button" class="btn btn-success" data-recover-id="${escapeHtml(m.id)}">Confirm Pickup Code</button>`;
      }

      const showCodeToRole = state.role === 'demo' || state.role === 'owner';
      const mapsLink = isSafeMapsUrl(m.handoffMapsUrl)
        ? `<a class="maps-link" href="${escapeHtml(m.handoffMapsUrl)}" target="_blank" rel="noopener noreferrer">Directions</a>`
        : '';
      const handoffInfo = m.hasHandoffCode || m.handoffLocation
        ? `<div class="handoff-banner">
            <strong>Verified Handoff Ready!</strong>
            ${showCodeToRole && unlocked?.handoffCode
              ? `Pickup Code: <code>${escapeHtml(unlocked.handoffCode)}</code> &middot;`
              : 'Private 6-digit pickup code issued &middot;'}
            Desk: <strong>${escapeHtml(m.handoffLocation)}</strong>
            ${mapsLink}
          </div>`
        : '';

      const feedbackInfo = m.verificationFeedback
        ? `<p class="muted mt-sm"><strong>Verification Agent:</strong> ${escapeHtml(m.verificationFeedback)}</p>`
        : '';

      return `
        <article class="match-card">
          <div class="match-top">
            <div class="flex-row">
              <span class="score-pill">${pct}% Match Confidence</span>
              <span class="status-pill ${escapeHtml(m.status)}">${escapeHtml(m.status.replace(/_/g, ' '))}</span>
            </div>
            <small class="muted">${escapeHtml(m.id)} &middot; Updated ${escapeHtml(formatTime(m.updatedAt))}</small>
          </div>

          <div class="match-pair">
            <div class="mini-item">
              ${lost.imageUrl ? `<img src="${escapeHtml(lost.imageUrl)}" alt="Lost item: ${escapeHtml(lost.title)}" />` : ''}
              <div>
                <span class="mini-type lost">LOST REPORT</span>
                <h3>${escapeHtml(lost.title)}</h3>
                <div class="mini-meta">${escapeHtml(lost.locationName)} &middot; ${escapeHtml(formatTime(lost.eventTimestamp))}</div>
                <div class="mini-meta">Owner: ${escapeHtml(lost.reporterName)}</div>
              </div>
            </div>

            <div class="mini-item">
              ${found.imageUrl ? `<img src="${escapeHtml(found.imageUrl)}" alt="Found item: ${escapeHtml(found.title)}" />` : ''}
              <div>
                <span class="mini-type found">FOUND REPORT</span>
                <h3>${escapeHtml(found.title)}</h3>
                <div class="mini-meta">${escapeHtml(found.locationName)} &middot; ${escapeHtml(formatTime(found.eventTimestamp))}</div>
                <div class="mini-meta">Finder: ${escapeHtml(found.reporterName)} ${found.hasPrivateDetails ? '&middot; Secret Guard Active' : ''}</div>
              </div>
            </div>
          </div>

          <p class="muted">${escapeHtml(m.explanation)}</p>

          <div class="signal-bars">
            ${renderSignalBar('Description', m.textScore)}
            ${renderSignalBar('Image AI', m.imageScore)}
            ${renderSignalBar('Location', m.locationScore)}
            ${renderSignalBar('Timeline', m.timeScore)}
          </div>

          ${feedbackInfo}
          ${handoffInfo}

          <div class="match-footer">
            <span class="muted text-xs">${m.verificationQuestions?.length || 0} ownership question(s) prepared</span>
            <div>${actionBtn}</div>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderSignalBar(label, score) {
  const pct = Math.round((score || 0) * 100);
  return `
    <div class="signal-item">
      <div class="signal-head"><span>${escapeHtml(label)}</span><strong>${pct}%</strong></div>
      <progress class="signal-progress" value="${pct}" max="100" aria-label="${escapeHtml(label)} similarity ${pct}%"></progress>
    </div>
  `;
}

function renderItems() {
  const grid = $('#itemsGrid');
  let items = state.dashboard?.items || [];
  if (state.itemFilter !== 'all') {
    items = items.filter((i) => i.type === state.itemFilter);
  }
  if (state.catalogCategory !== 'all') {
    items = items.filter((i) => i.category === state.catalogCategory);
  }
  if (state.catalogLocation !== 'all') {
    items = items.filter((i) => i.locationId === state.catalogLocation);
  }
  if (state.catalogSearch.trim()) {
    const q = state.catalogSearch.trim().toLowerCase();
    items = items.filter((i) => {
      const hay = `${i.title} ${i.description} ${i.locationName} ${i.category} ${(i.aiAttributes?.visualTags || []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }

  if (items.length === 0) {
    grid.innerHTML = `<div class="card"><p class="muted">No items match the current search and filter criteria.</p></div>`;
    return;
  }

  grid.innerHTML = items
    .map((item) => {
      const tags = (item.aiAttributes?.visualTags || []).slice(0, 5);
      return `
        <article class="item-card">
          ${item.imageUrl ? `<img src="${escapeHtml(item.imageUrl)}" alt="${escapeHtml(item.title)}" />` : ''}
          <div class="item-card-body">
            <div class="flex-between">
              <span class="mini-type ${escapeHtml(item.type)}">${escapeHtml(item.type.toUpperCase())} &middot; ${escapeHtml(item.category)}</span>
              <span class="status-pill ${escapeHtml(item.status)}">${escapeHtml(item.status.replace(/_/g, ' '))}</span>
            </div>
            <h3>${escapeHtml(item.title)}</h3>
            <p class="muted text-xs">${escapeHtml(item.description)}</p>
            <div class="mini-meta">${escapeHtml(item.locationName)} &middot; ${escapeHtml(formatTime(item.eventTimestamp))}</div>
            <div class="tags-row">
              ${tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}
            </div>
            <div class="item-actions">
              <small class="muted">${escapeHtml(item.reporterName)}</small>
              <button type="button" class="btn btn-ghost btn-xs" data-withdraw-id="${escapeHtml(item.id)}">Withdraw</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderCampusMap() {
  const container = $('#campusMapContainer');
  const detailsEl = $('#mapZoneDetails');
  if (!container || !state.meta) return;

  const items = state.dashboard?.items || [];
  const matches = state.dashboard?.matches || [];
  const locs = state.meta.locations || [];
  const locMap = new Map(locs.map((l) => [l.id, l]));

  const matchLines = matches
    .filter((m) => m.status !== 'DISMISSED' && m.lostItem && m.foundItem)
    .map((m) => {
      const a = locMap.get(m.lostItem.locationId);
      const b = locMap.get(m.foundItem.locationId);
      if (!a || !b || a.id === b.id) return '';
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#f59e0b" stroke-width="3" stroke-dasharray="8 6" opacity="0.75" />`;
    })
    .join('');

  const nodes = locs
    .map((loc) => {
      const lostCount = items.filter((i) => i.locationId === loc.id && i.type === 'lost').length;
      const foundCount = items.filter((i) => i.locationId === loc.id && i.type === 'found').length;
      const isSelected = state.selectedMapZone === loc.id;
      return `
        <g class="map-node" data-zone-id="${escapeHtml(loc.id)}" tabindex="0" role="button" aria-label="${escapeHtml(loc.name)}: ${lostCount} lost, ${foundCount} found">
          <circle class="node-ring" cx="${loc.x}" cy="${loc.y}" r="${isSelected ? 34 : 28}" fill="#1e1629" stroke="${isSelected ? '#f59e0b' : 'rgba(255,255,255,0.28)'}" stroke-width="${isSelected ? 3.5 : 2}" />
          <text x="${loc.x}" y="${loc.y - 4}" text-anchor="middle" fill="#fb7185" font-size="13" font-weight="bold">L:${lostCount}</text>
          <text x="${loc.x}" y="${loc.y + 13}" text-anchor="middle" fill="#10b981" font-size="13" font-weight="bold">F:${foundCount}</text>
          <text x="${loc.x}" y="${loc.y + 48}" text-anchor="middle" fill="#f5f3f7" font-size="14" font-weight="600">${escapeHtml(loc.name)}</text>
        </g>
      `;
    })
    .join('');

  container.innerHTML = `
    <svg viewBox="0 0 920 840" role="group" aria-label="Interactive Campus Lost and Found Spatial Map">
      <defs>
        <pattern id="grid" width="80" height="80" patternUnits="userSpaceOnUse">
          <path d="M 80 0 L 0 0 0 80" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="1"/>
        </pattern>
      </defs>
      <rect width="920" height="840" fill="url(#grid)" />
      ${matchLines}
      ${nodes}
    </svg>
  `;

  const activeZone = locMap.get(state.selectedMapZone) || locs[0];
  if (activeZone && detailsEl) {
    const zoneItems = items.filter((i) => i.locationId === activeZone.id);
    const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${activeZone.lat},${activeZone.lng}`;
    detailsEl.innerHTML = `
      <h3>${escapeHtml(activeZone.name)}</h3>
      <p class="muted mb-sm">Zone: ${escapeHtml(activeZone.zone)}<br/>Handoff Desk: <strong>${escapeHtml(activeZone.desk)}</strong> <a class="maps-link" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">Open in Google Maps</a></p>
      <div class="stack-list mb-sm">
        ${zoneItems.length
          ? zoneItems.map((i) => `<div class="mini-item mini-item-compact"><div><span class="mini-type ${escapeHtml(i.type)}">${escapeHtml(i.type.toUpperCase())}</span><h4>${escapeHtml(i.title)}</h4></div></div>`).join('')
          : '<p class="muted">No items reported at this location.</p>'}
      </div>
      <button type="button" id="filterZoneBtn" class="btn btn-secondary btn-xs">View in Registry</button>
    `;
  }
}

function renderNotifications() {
  const list = $('#notificationsList');
  let notifs = state.dashboard?.notifications || [];
  if (state.notifFilter === 'unread') {
    notifs = notifs.filter((n) => !n.isRead);
  }
  if (notifs.length === 0) {
    list.innerHTML = `<div class="card"><p class="muted">No notifications matching this filter.</p></div>`;
    return;
  }
  list.innerHTML = notifs
    .map(
      (n) => `
      <div class="notif-card ${n.isRead ? '' : 'unread'}">
        <div>
          <div class="notif-title-row">
            <span class="tag">${escapeHtml(n.channel)}</span>
            <strong>${escapeHtml(n.title)}</strong>
          </div>
          <p class="muted notif-msg">${escapeHtml(n.message)}</p>
          <small class="muted">To: ${escapeHtml(n.recipientName)} (${escapeHtml(n.recipientContact)}) &middot; ${escapeHtml(formatTime(n.createdAt))}</small>
        </div>
        ${n.isRead ? '<span class="tag">Read</span>' : `<button type="button" class="btn btn-ghost btn-xs" data-read-notif="${escapeHtml(n.id)}">Mark Read</button>`}
      </div>
    `
    )
    .join('');
}

function renderTraces() {
  const list = $('#tracesList');
  const traces = state.dashboard?.traces || [];
  list.innerHTML = traces
    .map(
      (t) => `
      <div class="trace-card">
        <div>
          <div class="notif-title-row">
            <span class="score-pill score-pill-sm">${escapeHtml(t.agentName)}</span>
            <span class="tag">${escapeHtml(t.stage)}</span>
          </div>
          <p class="trace-summary">${escapeHtml(t.summary)}</p>
        </div>
        <small class="muted">${escapeHtml(formatTime(t.createdAt))}</small>
      </div>
    `
    )
    .join('');
}

let lastFocusedElement = null;

function openModal(title, html) {
  lastFocusedElement = document.activeElement;
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('#modalBackdrop').classList.remove('hidden');
  const firstInput = $('#modalBody input, #modalBody button, #closeModalBtn');
  if (firstInput) firstInput.focus();
}

function closeModal() {
  $('#modalBackdrop').classList.add('hidden');
  if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
    lastFocusedElement.focus();
  }
}

function trapModalFocus(e) {
  if (e.key !== 'Tab' || $('#modalBackdrop').classList.contains('hidden')) return;
  const focusables = Array.from(
    $('#modalBackdrop').querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')
  );
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function openVerificationModal(matchId) {
  const match = state.dashboard.matches.find((m) => m.id === matchId);
  if (!match) return;

  const qs = match.verificationQuestions || [];
  openModal(
    `Verify Ownership — ${match.lostItem?.title || 'Item'}`,
    `
      <p class="muted mb-md">
        Answer the Verification Agent's questions below. Your responses are graded against the finder's hidden notes.
      </p>
      <form id="verifyForm" class="stack-form">
        ${qs
          .map(
            (q, idx) => `
          <label>
            <strong>Q${idx + 1}: ${escapeHtml(q.prompt)}</strong>
            <input type="text" class="verify-answer-input" data-idx="${idx}" placeholder="Type your answer..." required />
          </label>
        `
          )
          .join('')}
        <button type="submit" id="verifySubmitBtn" class="btn btn-primary">Submit Ownership Proof</button>
      </form>
    `
  );

  $('#verifyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const answers = $$('.verify-answer-input').map((inp) => inp.value);
    const submitBtn = $('#verifySubmitBtn');
    try {
      submitBtn.disabled = true;
      const res = await api(`/api/matches/${encodeURIComponent(matchId)}/verify`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
      });
      if (res.match?.handoffCode) {
        saveSessionEntry('lfd_unlocked_handoffs', state.unlockedHandoffs, matchId, {
          handoffCode: res.match.handoffCode,
          claimToken: res.match.claimToken || '',
        });
      }
      closeModal();
      await refreshDashboard();
      if (res.match.status === 'HANDOFF_SCHEDULED') {
        showToast(`Verified! Private Pickup Code: ${res.match.handoffCode}`);
      } else {
        showToast('Verification declined — check feedback on the match card.');
      }
    } catch (err) {
      submitBtn.disabled = false;
      showToast(err.message);
    }
  });
}

function openRecoveryModal(matchId) {
  const match = state.dashboard.matches.find((m) => m.id === matchId);
  if (!match) return;

  const isDeskMode = state.role === 'desk';
  const unlocked = state.unlockedHandoffs[matchId];
  const prefillCode = !isDeskMode && unlocked?.handoffCode ? unlocked.handoffCode : '';

  openModal(
    'Confirm Item Recovery Handoff',
    `
      <p class="muted mb-sm">
        Enter the 6-digit handoff code at <strong>${escapeHtml(match.handoffLocation)}</strong> to mark this item recovered.
      </p>
      ${isDeskMode || !unlocked?.handoffCode
        ? '<p class="muted text-sm mb-sm">Enter the 6-digit pickup code provided to the verified owner.</p>'
        : `<p class="text-sm mb-sm">Your Verified Pickup Code: <code>${escapeHtml(unlocked.handoffCode)}</code></p>`}
      <form id="recoverForm" class="stack-form">
        <label>
          6-Digit Handoff Code
          <input type="text" id="handoffCodeInput" value="${escapeHtml(prefillCode)}" placeholder="Enter 6-digit code" required />
        </label>
        <button type="submit" id="recoverSubmitBtn" class="btn btn-success">Complete Recovery &amp; Close Case</button>
      </form>
    `
  );

  $('#recoverForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = $('#recoverSubmitBtn');
    try {
      submitBtn.disabled = true;
      await api(`/api/matches/${encodeURIComponent(matchId)}/recover`, {
        method: 'POST',
        body: JSON.stringify({ handoffCode: $('#handoffCodeInput').value }),
      });
      closeModal();
      await refreshDashboard();
      showToast('Item marked RECOVERED! Case closed.');
    } catch (err) {
      submitBtn.disabled = false;
      showToast(err.message);
    }
  });
}

function populateFormOptions() {
  const catSel = $('#reportCategory');
  const locSel = $('#reportLocation');
  const catFilter = $('#catalogCategoryFilter');
  const locFilter = $('#catalogLocationFilter');

  const catOptions = state.meta.categories
    .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
    .join('');
  const locOptions = state.meta.locations
    .map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.name)} (${escapeHtml(l.zone)})</option>`)
    .join('');

  catSel.innerHTML = catOptions;
  locSel.innerHTML = locOptions;
  if (catFilter) {
    catFilter.innerHTML = `<option value="all">All Categories</option>${catOptions}`;
  }
  if (locFilter) {
    locFilter.innerHTML = `<option value="all">All Locations</option>${state.meta.locations
      .map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.name)}</option>`)
      .join('')}`;
  }
  $('#reportTime').value = toDatetimeLocalValue();
}

function setImagePreview(dataUrl, palette = [], signature = []) {
  state.uploadedImageData = dataUrl || '';
  state.uploadedPalette = Array.isArray(palette) ? palette : [];
  state.uploadedSignature = Array.isArray(signature) ? signature : [];
  if (state.uploadedImageData) {
    $('#imagePreview').src = state.uploadedImageData;
    $('#imagePreviewWrap').classList.remove('hidden');
  } else {
    $('#imagePreviewWrap').classList.add('hidden');
    const fileInput = $('#reportImageInput');
    if (fileInput) fileInput.value = '';
  }
}

function applyDemoPreset(presetKey) {
  if (presetKey === 'found_headphones') {
    $('#reportType').value = 'found';
    $('#reportType').dispatchEvent(new Event('change'));
    $('#reportCategory').value = 'Electronics';
    $('#reportTitle').value = 'Black Sony WH-1000XM5 Wireless Headphones';
    $('#reportLocation').value = 'auditorium';
    $('#reportTime').value = toDatetimeLocalValue();
    $('#reportDescription').value = 'Found black Sony over-ear wireless headphones inside a charcoal fabric zip case under row G seats.';
    $('#reportPrivateDetails').value = 'Contains braided USB-C cable and gold airplane adapter inside mesh pocket';
    $('#reportName').value = 'Usher Staff';
    $('#reportContact').value = 'auditorium@campus.edu';
    setImagePreview(state.meta.sampleImages.headphones);
  } else if (presetKey === 'lost_book') {
    $('#reportType').value = 'lost';
    $('#reportType').dispatchEvent(new Event('change'));
    $('#reportCategory').value = 'Book';
    $('#reportTitle').value = 'Algorithms Hardcover Textbook';
    $('#reportLocation').value = 'main-library';
    $('#reportTime').value = toDatetimeLocalValue(new Date(Date.now() - 3 * 3600 * 1000));
    $('#reportDescription').value = 'Left my crimson and gold hardcover algorithms textbook in study room 3B at the library.';
    $('#reportName').value = 'Rohan Kulkarni';
    $('#reportContact').value = 'rohan.k@campus.edu';
    setImagePreview(state.meta.sampleImages.book);
  }
}

async function refreshDashboard() {
  state.dashboard = await api('/api/dashboard');
  renderDashboard();
}

function bindDelegatedListeners() {
  $('#matchesList').addEventListener('click', async (e) => {
    const verifyBtn = e.target.closest('[data-verify-id]');
    if (verifyBtn) {
      openVerificationModal(verifyBtn.dataset.verifyId);
      return;
    }
    const recoverBtn = e.target.closest('[data-recover-id]');
    if (recoverBtn) {
      openRecoveryModal(recoverBtn.dataset.recoverId);
      return;
    }
    const dismissBtn = e.target.closest('[data-dismiss-id]');
    if (dismissBtn) {
      try {
        dismissBtn.disabled = true;
        await api(`/api/matches/${encodeURIComponent(dismissBtn.dataset.dismissId)}/dismiss`, { method: 'POST' });
        await refreshDashboard();
        showToast('Match dismissed and excluded from future sweeps.');
      } catch (err) {
        dismissBtn.disabled = false;
        showToast(err.message);
      }
    }
  });

  $('#itemsGrid').addEventListener('click', async (e) => {
    const withdrawBtn = e.target.closest('[data-withdraw-id]');
    if (!withdrawBtn) return;
    const itemId = withdrawBtn.dataset.withdrawId;
    try {
      withdrawBtn.disabled = true;
      const token = state.editTokens[itemId] || '';
      await api(`/api/items/${encodeURIComponent(itemId)}`, {
        method: 'DELETE',
        headers: token ? { 'X-Edit-Token': token } : {},
      });
      await refreshDashboard();
      showToast('Report withdrawn from registry.');
    } catch (err) {
      withdrawBtn.disabled = false;
      showToast(err.message);
    }
  });

  $('#notificationsList').addEventListener('click', async (e) => {
    const readBtn = e.target.closest('[data-read-notif]');
    if (!readBtn) return;
    try {
      readBtn.disabled = true;
      await api(`/api/notifications/${encodeURIComponent(readBtn.dataset.readNotif)}/read`, { method: 'POST' });
      await refreshDashboard();
    } catch (err) {
      readBtn.disabled = false;
      showToast(err.message);
    }
  });

  $('#campusMapContainer').addEventListener('click', (e) => {
    const node = e.target.closest('.map-node');
    if (node) {
      state.selectedMapZone = node.dataset.zoneId;
      renderCampusMap();
    }
  });

  $('#campusMapContainer').addEventListener('keydown', (e) => {
    const node = e.target.closest('.map-node');
    if (node && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      state.selectedMapZone = node.dataset.zoneId;
      renderCampusMap();
    }
  });

  $('#mapZoneDetails').addEventListener('click', (e) => {
    if (e.target.closest('#filterZoneBtn')) {
      const activeId = state.selectedMapZone || state.meta?.locations?.[0]?.id;
      if (activeId) {
        state.catalogLocation = activeId;
        $('#catalogLocationFilter').value = activeId;
        renderItems();
        switchTab('catalog', { focusTab: true });
      }
    }
  });
}

async function init() {
  state.meta = await api('/api/meta');
  populateFormOptions();
  bindDelegatedListeners();
  await refreshDashboard();

  const tabButtons = $$('.tab');
  tabButtons.forEach((btn, idx) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      let targetIdx = null;
      if (e.key === 'ArrowRight') targetIdx = (idx + 1) % tabButtons.length;
      else if (e.key === 'ArrowLeft') targetIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
      else if (e.key === 'Home') targetIdx = 0;
      else if (e.key === 'End') targetIdx = tabButtons.length - 1;
      if (targetIdx !== null) {
        e.preventDefault();
        switchTab(tabButtons[targetIdx].dataset.tab, { focusTab: true });
      }
    });
  });

  $$('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.itemFilter = btn.dataset.filter;
      $$('[data-filter]').forEach((b) => {
        const isActive = b === btn;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-pressed', String(isActive));
      });
      renderItems();
    });
  });

  $('#roleSelect')?.addEventListener('change', (e) => {
    state.role = e.target.value;
    renderDashboard();
    showToast(`Switched view to ${e.target.options[e.target.selectedIndex].text}`);
  });

  $('#catalogSearch')?.addEventListener('input', (e) => {
    state.catalogSearch = e.target.value;
    renderItems();
  });

  $('#catalogCategoryFilter')?.addEventListener('change', (e) => {
    state.catalogCategory = e.target.value;
    renderItems();
  });

  $('#catalogLocationFilter')?.addEventListener('change', (e) => {
    state.catalogLocation = e.target.value;
    renderItems();
  });

  $$('[data-notif-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.notifFilter = btn.dataset.notifFilter;
      $$('[data-notif-filter]').forEach((b) => {
        const isActive = b === btn;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-pressed', String(isActive));
      });
      renderNotifications();
    });
  });

  $('#markAllReadBtn')?.addEventListener('click', async () => {
    const btn = $('#markAllReadBtn');
    try {
      btn.disabled = true;
      await api('/api/notifications/read-all', { method: 'POST' });
      await refreshDashboard();
      showToast('All notifications marked read.');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('#reportType').addEventListener('change', (e) => {
    $('#privateDetailsGroup').classList.toggle('hidden', e.target.value !== 'found');
  });

  $('#reportImageInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) {
      showToast('Image file must be under 12 MB.');
      e.target.value = '';
      return;
    }
    try {
      const { dataUrl, palette, signature } = await processUploadedImageFile(file);
      setImagePreview(dataUrl, palette, signature);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('#clearImageBtn').addEventListener('click', () => setImagePreview(''));

  $$('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyDemoPreset(btn.dataset.preset));
  });

  $('#reportForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = $('#submitReportBtn');
    const rawTime = $('#reportTime').value;
    const payload = {
      type: $('#reportType').value,
      category: $('#reportCategory').value,
      title: $('#reportTitle').value,
      locationId: $('#reportLocation').value,
      eventTimestamp: rawTime ? new Date(rawTime).toISOString() : new Date().toISOString(),
      description: $('#reportDescription').value,
      privateDetails: $('#reportPrivateDetails').value,
      reporterName: $('#reportName').value,
      reporterContact: $('#reportContact').value,
      imageData: state.uploadedImageData,
      imagePalette: state.uploadedPalette,
      imageSignature: state.uploadedSignature,
    };

    try {
      submitBtn.disabled = true;
      const res = await api('/api/items', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.editToken && res.item?.id) {
        saveSessionEntry('lfd_edit_tokens', state.editTokens, res.item.id, res.editToken);
      }
      $('#reportForm').reset();
      $('#reportTime').value = toDatetimeLocalValue();
      $('#privateDetailsGroup').classList.add('hidden');
      setImagePreview('');
      await refreshDashboard();
      const box = $('#submitResultBox');
      box.classList.remove('hidden');
      const safeTags = (res.item.aiAttributes?.visualTags || []).map(escapeHtml).join(', ');
      box.innerHTML = `
        <strong>Agent Pipeline Complete!</strong><br/>
        Extracted tags: ${safeTags}<br/>
        Discovered matches: <strong>${res.matches.length}</strong>
      `;
      showToast(
        res.matches.length > 0
          ? `Found ${res.matches.length} AI match(es)! Check Smart Matches tab.`
          : 'Report logged & indexed by Vision Agent.'
      );
      if (res.matches.length > 0) {
        setTimeout(() => switchTab('matches'), 900);
      }
    } catch (err) {
      showToast(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  $('#sweepBtn').addEventListener('click', async () => {
    const btn = $('#sweepBtn');
    try {
      btn.disabled = true;
      const res = await api('/api/sweep', { method: 'POST' });
      await refreshDashboard();
      showToast(`Detective sweep complete: ${res.totalMatches} active match(es).`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('#resetDemoBtn').addEventListener('click', async () => {
    const btn = $('#resetDemoBtn');
    try {
      btn.disabled = true;
      await api('/api/demo/reset', { method: 'POST' });
      state.unlockedHandoffs = {};
      state.editTokens = {};
      try {
        sessionStorage.removeItem('lfd_unlocked_handoffs');
        sessionStorage.removeItem('lfd_edit_tokens');
      } catch {
        // Ignore storage errors
      }
      await refreshDashboard();
      showToast('Demo dataset reset and re-indexed.');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('#closeModalBtn').addEventListener('click', closeModal);
  $('#modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });
  document.addEventListener('keydown', (e) => {
    trapModalFocus(e);
    if (e.key === 'Escape' && !$('#modalBackdrop').classList.contains('hidden')) {
      closeModal();
    }
  });
}

init().catch((err) => {
  console.error(err);
  showToast('Failed to initialize app: ' + err.message);
});
