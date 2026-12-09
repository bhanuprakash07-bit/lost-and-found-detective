const { initDb, queries } = require('./db');
const { processNewItemReport } = require('./agents/orchestrator');

function makeSvgDataUrl({ bg = '#151924', accent = '#3b82f6', secondary = '#e5e7eb', label = 'ITEM', shape = 'rect' }) {
  let inner = '';
  if (shape === 'laptop') {
    inner = `
      <rect x="48" y="34" width="144" height="90" rx="8" fill="${accent}" stroke="${secondary}" stroke-width="4"/>
      <rect x="34" y="128" width="172" height="12" rx="5" fill="${secondary}"/>
      <circle cx="120" cy="79" r="10" fill="${secondary}"/>
    `;
  } else if (shape === 'wallet') {
    inner = `
      <rect x="52" y="48" width="136" height="86" rx="12" fill="${accent}" stroke="${secondary}" stroke-width="3"/>
      <rect x="132" y="76" width="58" height="30" rx="6" fill="${secondary}" opacity="0.88"/>
      <circle cx="148" cy="91" r="5" fill="${accent}"/>
    `;
  } else if (shape === 'idcard') {
    inner = `
      <rect x="46" y="46" width="148" height="92" rx="10" fill="${secondary}" stroke="${accent}" stroke-width="4"/>
      <rect x="62" y="64" width="38" height="46" rx="4" fill="${accent}"/>
      <rect x="112" y="66" width="66" height="10" rx="3" fill="${accent}"/>
      <rect x="112" y="84" width="52" height="8" rx="3" fill="#64748b"/>
    `;
  } else if (shape === 'headphones') {
    inner = `
      <path d="M68 106 A52 52 0 0 1 172 106" fill="none" stroke="${accent}" stroke-width="10" stroke-linecap="round"/>
      <rect x="56" y="96" width="22" height="42" rx="9" fill="${secondary}"/>
      <rect x="162" y="96" width="22" height="42" rx="9" fill="${secondary}"/>
    `;
  } else {
    inner = `
      <rect x="64" y="36" width="112" height="114" rx="8" fill="${accent}" stroke="${secondary}" stroke-width="3"/>
      <rect x="78" y="54" width="84" height="14" rx="3" fill="${secondary}"/>
    `;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 180" width="240" height="180">
    <rect width="240" height="180" rx="14" fill="${bg}"/>
    ${inner}
    <text x="120" y="164" text-anchor="middle" fill="${secondary}" font-family="sans-serif" font-size="12" font-weight="bold">${label}</text>
  </svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

const SAMPLE_IMAGES = {
  macbook: makeSvgDataUrl({ bg: '#161a26', accent: '#c0c6d0', secondary: '#f2f4f8', label: 'MACBOOK SILVER', shape: 'laptop' }),
  wallet: makeSvgDataUrl({ bg: '#141824', accent: '#1c305c', secondary: '#c4a276', label: 'NAVY WALLET', shape: 'wallet' }),
  idcard: makeSvgDataUrl({ bg: '#141923', accent: '#20a4a0', secondary: '#f2f4f8', label: 'STUDENT ID', shape: 'idcard' }),
  headphones: makeSvgDataUrl({ bg: '#18181f', accent: '#30343c', secondary: '#ec9c22', label: 'SONY BLACK', shape: 'headphones' }),
  book: makeSvgDataUrl({ bg: '#1a1520', accent: '#b02438', secondary: '#f2cc34', label: 'ALGORITHMS', shape: 'book' }),
};

async function seedDatabase({ reset = false } = {}) {
  initDb();
  const existing = require('./db').queries.listItems();
  if (!reset && existing.length > 0) {
    return { seeded: false, count: existing.length };
  }
  if (reset) {
    require('./db').queries.clearAll();
  }

  const now = Date.now();
  const hoursAgo = (h) => new Date(now - h * 3600 * 1000).toISOString();

  const demoReports = [
    {
      id: 'item_lost_laptop',
      type: 'lost',
      title: 'Apple MacBook Pro 14-inch Silver',
      category: 'Electronics',
      description: 'Silver aluminum Apple MacBook Pro laptop left on a study table on the 2nd floor. Has a small space sticker near the hinge.',
      locationId: 'main-library',
      eventTimestamp: hoursAgo(14),
      reporterName: 'Aarav Mehta',
      reporterContact: 'aarav.mehta@campus.edu',
      imageData: SAMPLE_IMAGES.macbook,
    },
    {
      id: 'item_found_laptop',
      type: 'found',
      title: 'Silver Apple Laptop',
      category: 'Electronics',
      description: 'Found a silver aluminum Apple laptop unattended near the quiet reading desks in Main Library.',
      locationId: 'main-library',
      eventTimestamp: hoursAgo(11),
      reporterName: 'Maya Lin',
      reporterContact: 'maya.lin@campus.edu',
      imageData: SAMPLE_IMAGES.macbook,
      privateDetails: 'NASA rocket sticker near screen hinge, serial ends 7742, slight scuff on bottom-left corner',
    },
    {
      id: 'item_lost_wallet',
      type: 'lost',
      title: 'Navy Leather Bifold Wallet',
      category: 'Wallet',
      description: 'Lost my dark navy blue leather wallet after grabbing lunch near Student Union.',
      locationId: 'student-union',
      eventTimestamp: hoursAgo(9),
      reporterName: 'Daniel Park',
      reporterContact: 'daniel.park@campus.edu',
      imageData: SAMPLE_IMAGES.wallet,
    },
    {
      id: 'item_found_wallet',
      type: 'found',
      title: 'Dark Blue Leather Wallet',
      category: 'Wallet',
      description: 'Picked up a navy leather bifold wallet with tan stitching from a bench outside the Cafeteria.',
      locationId: 'cafeteria',
      eventTimestamp: hoursAgo(7),
      reporterName: 'Sofia Patel',
      reporterContact: 'sofia.patel@campus.edu',
      imageData: SAMPLE_IMAGES.wallet,
      privateDetails: 'Contains green campus gym pass and silver transit card ending 4821',
    },
    {
      id: 'item_lost_id',
      type: 'lost',
      title: 'University Student ID Card',
      category: 'ID Card',
      description: 'Dropped my student ID card on a teal lanyard while walking between classes near Science Quad.',
      locationId: 'science-quad',
      eventTimestamp: hoursAgo(6),
      reporterName: 'Elena Rostova',
      reporterContact: 'elena.r@campus.edu',
      imageData: SAMPLE_IMAGES.idcard,
    },
    {
      id: 'item_found_id',
      type: 'found',
      title: 'Campus ID Card in Teal Lanyard',
      category: 'ID Card',
      description: 'Found a student identification card attached to a teal neck lanyard by the Engineering Hall entrance.',
      locationId: 'engineering-hall',
      eventTimestamp: hoursAgo(4),
      reporterName: 'Campus Patrol',
      reporterContact: 'security@campus.edu',
      imageData: SAMPLE_IMAGES.idcard,
      privateDetails: 'Student ID ending in 9034, Computer Science department badge',
    },
    {
      id: 'item_lost_headphones',
      type: 'lost',
      title: 'Sony WH-1000XM5 Black Headphones',
      category: 'Electronics',
      description: 'Black Sony wireless over-ear headphones in a charcoal fabric zip case left near row G.',
      locationId: 'auditorium',
      eventTimestamp: hoursAgo(3),
      reporterName: 'Liam Chen',
      reporterContact: 'liam.chen@campus.edu',
      imageData: SAMPLE_IMAGES.headphones,
    },
    {
      id: 'item_found_book',
      type: 'found',
      title: 'Hardcover Algorithms Textbook',
      category: 'Book',
      description: 'Crimson and gold hardcover computer science algorithms book left in study room 3B.',
      locationId: 'main-library',
      eventTimestamp: hoursAgo(2),
      reporterName: 'Library Desk',
      reporterContact: 'library@campus.edu',
      imageData: SAMPLE_IMAGES.book,
      privateDetails: 'Yellow sticky notes on chapter 4 Dynamic Programming and handwritten initials R.K. inside cover',
    },
  ];

  for (const report of demoReports) {
    await processNewItemReport(report);
  }

  return { seeded: true, count: demoReports.length };
}

module.exports = { seedDatabase, SAMPLE_IMAGES };
