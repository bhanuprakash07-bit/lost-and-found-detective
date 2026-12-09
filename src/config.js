const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // Ignore malformed optional .env file
  }
}

const PORT = Number(process.env.PORT) || 3456;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'detective.db');
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
const GEMINI_EMBEDDING_MODEL = (process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-001').trim();
const FIRESTORE_PROJECT_ID = (process.env.FIRESTORE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '').trim();
const ENABLE_FIRESTORE = process.env.ENABLE_FIRESTORE === 'true';

const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000;
const RATE_LIMIT_MAX_REQUESTS = Number(process.env.RATE_LIMIT_MAX_REQUESTS) || 120;
const MAX_HANDOFF_ATTEMPTS = Number(process.env.MAX_HANDOFF_ATTEMPTS) || 5;

// Campus & Venue spatial grid (x, y in meters on a 1200m x 900m campus map)
const CAMPUS_LOCATIONS = [
  { id: 'main-library', name: 'Main Library', zone: 'Academic Core', x: 320, y: 280, desk: 'Library Security Desk (1st Floor)', lat: 17.4455, lng: 78.3489 },
  { id: 'student-union', name: 'Student Union', zone: 'Central Hub', x: 520, y: 410, desk: 'Student Union Info Counter', lat: 17.4461, lng: 78.3498 },
  { id: 'engineering-hall', name: 'Engineering Hall', zone: 'North Campus', x: 240, y: 140, desk: 'Engineering Admin Room 104', lat: 17.4468, lng: 78.3484 },
  { id: 'science-quad', name: 'Science Quad', zone: 'North Campus', x: 460, y: 180, desk: 'Science Atrium Help Desk', lat: 17.4466, lng: 78.3494 },
  { id: 'cafeteria', name: 'Campus Cafeteria', zone: 'Central Hub', x: 580, y: 470, desk: 'Dining Services Lost & Found', lat: 17.4458, lng: 78.3502 },
  { id: 'auditorium', name: 'Main Auditorium', zone: 'Arts Wing', x: 760, y: 310, desk: 'Auditorium Box Office', lat: 17.4462, lng: 78.3510 },
  { id: 'sports-complex', name: 'Sports Complex', zone: 'South Campus', x: 690, y: 740, desk: 'Athletics Front Desk', lat: 17.4442, lng: 78.3507 },
  { id: 'parking-lot-b', name: 'Parking Lot B', zone: 'West Gate', x: 110, y: 560, desk: 'West Gate Security Booth', lat: 17.4450, lng: 78.3478 },
];

const ITEM_CATEGORIES = [
  'ID Card',
  'Electronics',
  'Wallet',
  'Book',
  'Personal Accessory',
  'Keys',
  'Bag',
  'Other',
];

const MATCH_WEIGHTS = {
  text: 0.36,
  image: 0.28,
  location: 0.20,
  time: 0.16,
};

const MATCH_THRESHOLD = 0.42;

module.exports = {
  PORT,
  DB_PATH,
  GEMINI_API_KEY,
  GEMINI_MODEL,
  GEMINI_EMBEDDING_MODEL,
  FIRESTORE_PROJECT_ID,
  ENABLE_FIRESTORE,
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
  MAX_HANDOFF_ATTEMPTS,
  CAMPUS_LOCATIONS,
  ITEM_CATEGORIES,
  MATCH_WEIGHTS,
  MATCH_THRESHOLD,
};
