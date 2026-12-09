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

// Campus & Venue spatial grid (x, y in meters on a 1200m x 900m campus map)
const CAMPUS_LOCATIONS = [
  { id: 'main-library', name: 'Main Library', zone: 'Academic Core', x: 320, y: 280, desk: 'Library Security Desk (1st Floor)' },
  { id: 'student-union', name: 'Student Union', zone: 'Central Hub', x: 520, y: 410, desk: 'Student Union Info Counter' },
  { id: 'engineering-hall', name: 'Engineering Hall', zone: 'North Campus', x: 240, y: 140, desk: 'Engineering Admin Room 104' },
  { id: 'science-quad', name: 'Science Quad', zone: 'North Campus', x: 460, y: 180, desk: 'Science Atrium Help Desk' },
  { id: 'cafeteria', name: 'Campus Cafeteria', zone: 'Central Hub', x: 580, y: 470, desk: 'Dining Services Lost & Found' },
  { id: 'auditorium', name: 'Main Auditorium', zone: 'Arts Wing', x: 760, y: 310, desk: 'Auditorium Box Office' },
  { id: 'sports-complex', name: 'Sports Complex', zone: 'South Campus', x: 690, y: 740, desk: 'Athletics Front Desk' },
  { id: 'parking-lot-b', name: 'Parking Lot B', zone: 'West Gate', x: 110, y: 560, desk: 'West Gate Security Booth' },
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
  CAMPUS_LOCATIONS,
  ITEM_CATEGORIES,
  MATCH_WEIGHTS,
  MATCH_THRESHOLD,
};
