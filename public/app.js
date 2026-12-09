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
};

const CLIENT_COLOR_PALETTE = {
  black: [22, 24, 29],
  charcoal: [48, 52, 60],
  gray: [128, 134, 145],
  silver: [192, 198, 208],
  white: [242, 244, 248],
  navy: [28, 48, 92],
  blue: [48, 112, 214],
  teal: [32, 164, 160],
  green: [46, 152, 92],
  red: [210, 56, 62],
  crimson: [176, 36, 56],
  amber: [236, 156, 34],
  yellow: [242, 204, 52],
  orange: [232, 112, 42],
  brown: [128, 82, 52],
  tan: [196, 162, 118],
  purple: [126, 78, 196],
  pink: [224, 108, 156],
  gold: [212, 175, 55],
};

function closestPaletteColor(r, g, b) {
  let best = 'gray';
  let minD = Infinity;
  for (const [name, ref] of Object.entries(CLIENT_COLOR_PALETTE)) {
    const d = Math.hypot(r - ref[0], g - ref[1], b - ref[2]);
    if (d < minD) {
      minD = d;
      best = name;
    }
  }
  return best;
}

function processUploadedImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      if (file.type === 'image/svg+xml' || rawUrl.startsWith('data:image/svg+xml')) {
        resolve({ dataUrl: rawUrl, palette: [] });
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

        // Quantize dominant colors from sampled pixels for offline raster image intelligence
        const sampleW = Math.min(w, 48);
        const sampleH = Math.min(h, 48);
        const sCanvas = document.createElement('canvas');
        sCanvas.width = sampleW;
        sCanvas.height = sampleH;
        const sCtx = sCanvas.getContext('2d');
        sCtx.drawImage(img, 0, 0, sampleW, sampleH);
        const pixels = sCtx.getImageData(0, 0, sampleW, sampleH).data;
        const counts = new Map();
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] < 128) continue;
          const name = closestPaletteColor(pixels[i], pixels[i + 1], pixels[i + 2]);
          counts.set(name, (counts.get(name) || 0) + 1);
        }
        const palette = [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([name]) => name);

        const compressedUrl = file.size > 200 * 1024 ? canvas.toDataURL('image/jpeg', 0.82) : rawUrl;
        resolve({ dataUrl: compressedUrl, palette });
      };
      img.onerror = () => resolve({ dataUrl: rawUrl, palette: [] });
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3600);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

function switchTab(tabName) {
  $$('.tab').forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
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

      let actionBtn = '';
      if (m.status === 'PROPOSED' || m.status === 'VERIFICATION_SENT' || m.status === 'REJECTED') {
        const verifyBtn = state.role === 'finder' || state.role === 'desk'
          ? ''
          : `<button type="button" class="btn btn-primary" data-verify-id="${escapeHtml(m.id)}">Answer Verification Questions</button>`;
        const dismissBtn = `<button type="button" class="btn btn-ghost btn-xs" data-dismiss-id="${escapeHtml(m.id)}">Not My Item</button>`;
        actionBtn = `<div style="display:flex;gap:8px;flex-wrap:wrap;">${verifyBtn}${dismissBtn}</div>`;
      } else if (m.status === 'HANDOFF_SCHEDULED') {
        actionBtn = `<button type="button" class="btn btn-success" data-recover-id="${escapeHtml(m.id)}">Confirm Pickup Code</button>`;
      }

      const showCodeToRole = state.role === 'demo' || state.role === 'owner';
      const handoffInfo = m.handoffCode
        ? `<div class="handoff-banner">
            <strong>Verified Handoff Ready!</strong>
            ${showCodeToRole ? `Pickup Code: <code>${escapeHtml(m.handoffCode)}</code> &middot;` : 'Awaiting owner pickup code at'}
            Desk: <strong>${escapeHtml(m.handoffLocation)}</strong>
          </div>`
        : '';

      const feedbackInfo = m.verificationFeedback
        ? `<p class="muted" style="margin-top:8px;"><strong>Verification Agent:</strong> ${escapeHtml(m.verificationFeedback)}</p>`
        : '';

      return `
        <article class="match-card">
          <div class="match-top">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <span class="score-pill">${pct}% Match Confidence</span>
              <span class="status-pill ${escapeHtml(m.status)}">${escapeHtml(m.status.replace(/_/g, ' '))}</span>
            </div>
            <small class="muted">${escapeHtml(m.id)} &middot; Updated ${formatTime(m.updatedAt)}</small>
          </div>

          <div class="match-pair">
            <div class="mini-item">
              ${lost.imageData ? `<img src="${lost.imageData}" alt="Lost item" />` : ''}
              <div>
                <span class="mini-type lost">LOST REPORT</span>
                <h4>${escapeHtml(lost.title)}</h4>
                <div class="mini-meta">${escapeHtml(lost.locationName)} &middot; ${formatTime(lost.eventTimestamp)}</div>
                <div class="mini-meta">Owner: ${escapeHtml(lost.reporterName)}</div>
              </div>
            </div>

            <div class="mini-item">
              ${found.imageData ? `<img src="${found.imageData}" alt="Found item" />` : ''}
              <div>
                <span class="mini-type found">FOUND REPORT</span>
                <h4>${escapeHtml(found.title)}</h4>
                <div class="mini-meta">${escapeHtml(found.locationName)} &middot; ${formatTime(found.eventTimestamp)}</div>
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
            <span class="muted" style="font-size:12px;">${m.verificationQuestions?.length || 0} ownership question(s) prepared</span>
            <div>${actionBtn}</div>
          </div>
        </article>
      `;
    })
    .join('');

  $$('[data-verify-id]').forEach((btn) => {
    btn.addEventListener('click', () => openVerificationModal(btn.dataset.verifyId));
  });
  $$('[data-dismiss-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/matches/${btn.dataset.dismissId}/dismiss`, { method: 'POST' });
        await refreshDashboard();
        showToast('Match dismissed and excluded from future sweeps.');
      } catch (err) {
        showToast(err.message);
      }
    });
  });
  $$('[data-recover-id]').forEach((btn) => {
    btn.addEventListener('click', () => openRecoveryModal(btn.dataset.recoverId));
  });
}

function renderSignalBar(label, score) {
  const pct = Math.round((score || 0) * 100);
  return `
    <div class="signal-item">
      <div class="signal-head"><span>${label}</span><strong>${pct}%</strong></div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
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
          ${item.imageData ? `<img src="${item.imageData}" alt="${escapeHtml(item.title)}" />` : ''}
          <div class="item-card-body">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span class="mini-type ${item.type}">${item.type.toUpperCase()} &middot; ${escapeHtml(item.category)}</span>
              <span class="status-pill ${escapeHtml(item.status)}">${escapeHtml(item.status.replace(/_/g, ' '))}</span>
            </div>
            <h4 style="margin:2px 0;">${escapeHtml(item.title)}</h4>
            <p class="muted" style="font-size:12px;">${escapeHtml(item.description)}</p>
            <div class="mini-meta">${escapeHtml(item.locationName)} &middot; ${formatTime(item.eventTimestamp)}</div>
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

  $$('[data-withdraw-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/items/${btn.dataset.withdrawId}`, { method: 'DELETE' });
        await refreshDashboard();
        showToast('Report withdrawn from registry.');
      } catch (err) {
        showToast(err.message);
      }
    });
  });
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
          <text x="${loc.x}" y="${loc.y - 4}" text-anchor="middle" fill="#f5f3f7" font-size="13" font-weight="bold">L:${lostCount}</text>
          <text x="${loc.x}" y="${loc.y + 13}" text-anchor="middle" fill="#10b981" font-size="13" font-weight="bold">F:${foundCount}</text>
          <text x="${loc.x}" y="${loc.y + 48}" text-anchor="middle" fill="#f5f3f7" font-size="14" font-weight="600">${escapeHtml(loc.name)}</text>
        </g>
      `;
    })
    .join('');

  container.innerHTML = `
    <svg viewBox="0 0 920 840" role="img" aria-label="Campus Lost and Found Spatial Map">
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
    detailsEl.innerHTML = `
      <h3>${escapeHtml(activeZone.name)}</h3>
      <p class="muted" style="margin-bottom:10px;">Zone: ${escapeHtml(activeZone.zone)}<br/>Handoff Desk: <strong>${escapeHtml(activeZone.desk)}</strong></p>
      <div class="stack-list" style="margin-bottom:12px;">
        ${zoneItems.length
          ? zoneItems.map((i) => `<div class="mini-item" style="padding:8px 10px;"><div><span class="mini-type ${i.type}">${i.type.toUpperCase()}</span><h4 style="margin:2px 0;">${escapeHtml(i.title)}</h4></div></div>`).join('')
          : '<p class="muted">No items reported at this location.</p>'}
      </div>
      <button type="button" id="filterZoneBtn" class="btn btn-secondary btn-xs">View in Registry</button>
    `;
    $('#filterZoneBtn')?.addEventListener('click', () => {
      state.catalogLocation = activeZone.id;
      $('#catalogLocationFilter').value = activeZone.id;
      renderItems();
      switchTab('catalog');
    });
  }

  $$('.map-node').forEach((node) => {
    const selectZone = () => {
      state.selectedMapZone = node.dataset.zoneId;
      renderCampusMap();
    };
    node.addEventListener('click', selectZone);
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectZone();
      }
    });
  });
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
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:4px;">
            <span class="tag">${escapeHtml(n.channel)}</span>
            <strong>${escapeHtml(n.title)}</strong>
          </div>
          <p class="muted" style="margin:0 0 6px;">${escapeHtml(n.message)}</p>
          <small class="muted">To: ${escapeHtml(n.recipientName)} (${escapeHtml(n.recipientContact)}) &middot; ${formatTime(n.createdAt)}</small>
        </div>
        ${n.isRead ? '<span class="tag">Read</span>' : `<button class="btn btn-ghost btn-xs" data-read-notif="${escapeHtml(n.id)}">Mark Read</button>`}
      </div>
    `
    )
    .join('');

  $$('[data-read-notif]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/notifications/${btn.dataset.readNotif}/read`, { method: 'POST' });
      await refreshDashboard();
    });
  });
}

function renderTraces() {
  const list = $('#tracesList');
  const traces = state.dashboard?.traces || [];
  list.innerHTML = traces
    .map(
      (t) => `
      <div class="trace-card">
        <div>
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:4px;">
            <span class="score-pill" style="font-size:11px;padding:2px 8px;">${escapeHtml(t.agentName)}</span>
            <span class="tag">${escapeHtml(t.stage)}</span>
          </div>
          <p style="margin:4px 0 0;font-size:13px;">${escapeHtml(t.summary)}</p>
        </div>
        <small class="muted">${formatTime(t.createdAt)}</small>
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

function openVerificationModal(matchId) {
  const match = state.dashboard.matches.find((m) => m.id === matchId);
  if (!match) return;

  const qs = match.verificationQuestions || [];
  openModal(
    `Verify Ownership — ${match.lostItem?.title || 'Item'}`,
    `
      <p class="muted" style="margin-bottom:14px;">
        Answer the Verification Agent's questions below. Your responses are graded against the finder's hidden notes.
      </p>
      <form id="verifyForm" style="display:flex;flex-direction:column;gap:12px;">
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
        <button type="submit" class="btn btn-primary">Submit Ownership Proof</button>
      </form>
    `
  );

  $('#verifyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const answers = $$('.verify-answer-input').map((inp) => inp.value);
    try {
      const res = await api(`/api/matches/${matchId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
      });
      closeModal();
      await refreshDashboard();
      if (res.match.status === 'HANDOFF_SCHEDULED') {
        showToast(`Verified! Handoff Code: ${res.match.handoffCode}`);
      } else {
        showToast('Verification declined — check feedback on the match card.');
      }
    } catch (err) {
      showToast(err.message);
    }
  });
}

function openRecoveryModal(matchId) {
  const match = state.dashboard.matches.find((m) => m.id === matchId);
  if (!match) return;

  const isDeskMode = state.role === 'desk';
  openModal(
    'Confirm Item Recovery Handoff',
    `
      <p class="muted" style="margin-bottom:12px;">
        Enter the 6-digit handoff code at <strong>${escapeHtml(match.handoffLocation)}</strong> to mark this item recovered.
      </p>
      ${isDeskMode
        ? '<p class="muted" style="font-size:13px;margin-bottom:12px;">Ask the claimant to provide their 6-digit pickup code.</p>'
        : `<p style="font-size:13px;margin-bottom:12px;">Owner Pickup Code: <code>${escapeHtml(match.handoffCode)}</code></p>`}
      <form id="recoverForm" style="display:flex;flex-direction:column;gap:12px;">
        <label>
          6-Digit Handoff Code
          <input type="text" id="handoffCodeInput" value="${isDeskMode ? '' : escapeHtml(match.handoffCode)}" placeholder="Enter 6-digit code" required />
        </label>
        <button type="submit" class="btn btn-success">Complete Recovery &amp; Close Case</button>
      </form>
    `
  );

  $('#recoverForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/matches/${matchId}/recover`, {
        method: 'POST',
        body: JSON.stringify({ handoffCode: $('#handoffCodeInput').value }),
      });
      closeModal();
      await refreshDashboard();
      showToast('Item marked RECOVERED! Case closed.');
    } catch (err) {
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

function setImagePreview(dataUrl, palette = []) {
  state.uploadedImageData = dataUrl || '';
  state.uploadedPalette = Array.isArray(palette) ? palette : [];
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

async function init() {
  state.meta = await api('/api/meta');
  populateFormOptions();
  await refreshDashboard();

  $$('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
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
    await api('/api/notifications/read-all', { method: 'POST' });
    await refreshDashboard();
    showToast('All notifications marked read.');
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
      const { dataUrl, palette } = await processUploadedImageFile(file);
      setImagePreview(dataUrl, palette);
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
    };

    try {
      const res = await api('/api/items', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      $('#reportForm').reset();
      $('#reportTime').value = toDatetimeLocalValue();
      $('#privateDetailsGroup').classList.add('hidden');
      setImagePreview('');
      await refreshDashboard();
      const box = $('#submitResultBox');
      box.classList.remove('hidden');
      box.innerHTML = `
        <strong>Agent Pipeline Complete!</strong><br/>
        Extracted tags: ${(res.item.aiAttributes.visualTags || []).join(', ')}<br/>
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
    }
  });

  $('#sweepBtn').addEventListener('click', async () => {
    const res = await api('/api/sweep', { method: 'POST' });
    await refreshDashboard();
    showToast(`Detective sweep complete: ${res.totalMatches} active match(es).`);
  });

  $('#resetDemoBtn').addEventListener('click', async () => {
    await api('/api/demo/reset', { method: 'POST' });
    await refreshDashboard();
    showToast('Demo dataset reset and re-indexed.');
  });

  $('#closeModalBtn').addEventListener('click', closeModal);
  $('#modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modalBackdrop').classList.contains('hidden')) {
      closeModal();
    }
  });
}

init().catch((err) => {
  console.error(err);
  showToast('Failed to initialize app: ' + err.message);
});
