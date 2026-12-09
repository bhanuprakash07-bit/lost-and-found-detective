const COLOR_PALETTE = {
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

const KNOWN_BRANDS = [
  'apple', 'macbook', 'iphone', 'ipad', 'airpods', 'samsung', 'galaxy',
  'sony', 'bose', 'dell', 'lenovo', 'thinkpad', 'hp', 'asus', 'logitech',
  'anker', 'hydroflask', 'yeti', 'nike', 'adidas', 'fossil', 'casio',
  'garmin', 'rayban', 'herschel', 'fjallraven', 'coach', 'bellroy',
  'kindle', 'nintendo', 'switch', 'university', 'campus',
];

const KNOWN_MATERIALS = [
  'leather', 'aluminum', 'metal', 'plastic', 'canvas', 'nylon',
  'denim', 'silicone', 'glass', 'paper', 'hardcover', 'stainless', 'fabric',
];

const SYNONYM_CANONICAL = {
  earphones: 'headphones',
  earbuds: 'headphones',
  headset: 'headphones',
  airpods: 'headphones',
  macbook: 'laptop',
  notebook: 'laptop',
  ultrabook: 'laptop',
  rucksack: 'backpack',
  knapsack: 'backpack',
  satchel: 'bag',
  handbag: 'bag',
  purse: 'wallet',
  billfold: 'wallet',
  bifold: 'wallet',
  cardholder: 'wallet',
  spectacles: 'glasses',
  eyeglasses: 'glasses',
  shades: 'sunglasses',
  cellphone: 'phone',
  smartphone: 'phone',
  iphone: 'phone',
  textbook: 'book',
  hardback: 'hardcover',
  badge: 'id',
  identification: 'id',
  lanyard: 'strap',
  flask: 'bottle',
  tumbler: 'bottle',
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'near', 'around',
  'lost', 'found', 'item', 'left', 'dropped', 'inside', 'outside', 'looks',
  'like', 'have', 'has', 'was', 'were', 'are', 'been', 'into', 'onto',
  'about', 'very', 'some', 'small', 'large', 'please', 'help', 'return',
]);

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return null;
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function closestColorName(rgb) {
  let bestName = 'gray';
  let bestDist = Infinity;
  for (const [name, ref] of Object.entries(COLOR_PALETTE)) {
    const d = Math.hypot(rgb[0] - ref[0], rgb[1] - ref[1], rgb[2] - ref[2]);
    if (d < bestDist) {
      bestDist = d;
      bestName = name;
    }
  }
  return bestName;
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

function expandWithSynonyms(tokens) {
  const out = new Set(tokens);
  for (const t of tokens) {
    if (SYNONYM_CANONICAL[t]) {
      out.add(SYNONYM_CANONICAL[t]);
    }
  }
  return [...out];
}

function decodeSvgFromDataUrl(imageData) {
  if (!imageData) return '';
  if (imageData.startsWith('<svg')) return imageData;
  if (imageData.startsWith('data:image/svg+xml;base64,')) {
    return Buffer.from(imageData.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
  }
  if (imageData.startsWith('data:image/svg+xml;utf8,')) {
    return decodeURIComponent(imageData.slice('data:image/svg+xml;utf8,'.length));
  }
  if (imageData.startsWith('data:image/svg+xml,')) {
    return decodeURIComponent(imageData.slice('data:image/svg+xml,'.length));
  }
  return '';
}

function computeByteHistogram(buf) {
  const bins = new Array(16).fill(0);
  if (!buf || buf.length === 0) return bins;
  const sampleLimit = Math.min(buf.length, 16384);
  for (let i = 0; i < sampleLimit; i += 1) {
    bins[buf[i] >> 4] += 1;
  }
  const norm = Math.hypot(...bins) || 1;
  return bins.map((v) => Number((v / norm).toFixed(4)));
}

function extractVisualFeatures(imageData) {
  if (!imageData || typeof imageData !== 'string') {
    return { hasImage: false, svgColors: [], byteHist: [], dimensions: null, mimeType: null };
  }

  const mimeMatch = imageData.match(/^data:([^;,]+)/);
  const mimeType = mimeMatch ? mimeMatch[1] : (imageData.startsWith('<svg') ? 'image/svg+xml' : 'unknown');

  const svgText = decodeSvgFromDataUrl(imageData);
  if (svgText) {
    const hexMatches = svgText.match(/#[0-9a-fA-F]{3,6}\b/g) || [];
    const rgbList = hexMatches
      .map(hexToRgb)
      .filter(Boolean)
      .filter(([r, g, b]) => !(r < 20 && g < 20 && b < 26));

    const colorCounts = new Map();
    for (const rgb of rgbList) {
      const name = closestColorName(rgb);
      colorCounts.set(name, (colorCounts.get(name) || 0) + 1);
    }

    const svgColors = [...colorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name)
      .slice(0, 4);

    const svgLabels = (svgText.match(/>([^<]{2,40})</g) || [])
      .map((s) => s.slice(1, -1).trim())
      .filter((s) => s.length >= 2 && !s.startsWith('{'));

    return {
      hasImage: true,
      mimeType: 'image/svg+xml',
      svgColors,
      svgRgb: rgbList.slice(0, 6),
      svgLabels,
      byteHist: computeByteHistogram(Buffer.from(svgText, 'utf8')),
      dimensions: null,
    };
  }

  const b64Match = imageData.match(/^data:image\/[^;]+;base64,(.+)$/s);
  const buf = b64Match
    ? Buffer.from(b64Match[1], 'base64')
    : Buffer.from(imageData.slice(0, 4096), 'utf8');

  let dimensions = null;
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    dimensions = {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  }

  return {
    hasImage: buf.length > 0,
    mimeType,
    svgColors: [],
    svgRgb: [],
    svgLabels: [],
    byteHist: computeByteHistogram(buf),
    dimensions,
  };
}

/**
 * Extracts public visual/semantic attributes from an item report without touching privateDetails.
 * @param {object} item
 * @returns {object}
 */
function analyzeItemLocally({ title, category, description, imageData, imagePalette, imageSignature }) {
  const publicText = `${title || ''} ${category || ''} ${description || ''}`;
  const rawTokens = tokenize(publicText);
  const tokens = expandWithSynonyms(rawTokens);

  const detectedColors = [];
  for (const colorName of Object.keys(COLOR_PALETTE)) {
    if (tokens.includes(colorName) && !detectedColors.includes(colorName)) {
      detectedColors.push(colorName);
    }
  }
  if (tokens.includes('space') && tokens.includes('gray') && !detectedColors.includes('gray')) {
    detectedColors.push('gray');
  }
  if (tokens.includes('dark') && detectedColors.length === 0) {
    detectedColors.push('charcoal');
  }

  const visual = extractVisualFeatures(imageData);
  for (const c of visual.svgColors) {
    if (!detectedColors.includes(c)) {
      detectedColors.push(c);
    }
  }
  if (Array.isArray(imagePalette)) {
    for (const c of imagePalette) {
      const normalized = String(c || '').toLowerCase();
      if (COLOR_PALETTE[normalized] && !detectedColors.includes(normalized)) {
        detectedColors.push(normalized);
      }
    }
  }

  if (detectedColors.length === 0) {
    detectedColors.push('charcoal');
  }

  const colorRgb = detectedColors.map((c) => COLOR_PALETTE[c] || [128, 134, 145]);
  const brands = KNOWN_BRANDS.filter((b) => rawTokens.includes(b));
  const materials = KNOWN_MATERIALS.filter((m) => rawTokens.includes(m));
  const ocrTokens = tokenize((visual.svgLabels || []).join(' '));

  const visualTags = Array.from(
    new Set([
      category ? category.toLowerCase() : 'item',
      ...detectedColors.slice(0, 3),
      ...brands,
      ...materials,
      ...ocrTokens,
    ])
  );

  const sanitizedSignature = Array.isArray(imageSignature)
    ? imageSignature.slice(0, 48).map((n) => Number(Number(n).toFixed(4)))
    : [];

  return {
    objectType: category || 'Other',
    dominantColors: detectedColors.slice(0, 4),
    colorRgb: colorRgb.slice(0, 4),
    brands,
    materials,
    keywords: Array.from(new Set([...tokens, ...ocrTokens])).slice(0, 28),
    titleTokens: expandWithSynonyms(tokenize(title)),
    ocrHints: visual.svgLabels || [],
    visualTags,
    hasImage: visual.hasImage,
    imageMimeType: visual.mimeType,
    imageDimensions: visual.dimensions,
    byteHistogram: visual.byteHist,
    imageSignature: sanitizedSignature,
    analysisSource: 'local-image-intelligence',
  };
}

module.exports = {
  COLOR_PALETTE,
  SYNONYM_CANONICAL,
  tokenize,
  expandWithSynonyms,
  extractVisualFeatures,
  analyzeItemLocally,
};
