const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { DB_PATH } = require('./config');

let dbInstance = null;

function initDb(customPath) {
  const targetPath = customPath || DB_PATH;
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('lost', 'found')),
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      location_id TEXT NOT NULL,
      location_name TEXT NOT NULL,
      event_timestamp TEXT NOT NULL,
      reporter_name TEXT NOT NULL,
      reporter_contact TEXT NOT NULL,
      image_data TEXT DEFAULT '',
      private_details TEXT DEFAULT '',
      ai_attributes_json TEXT DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'OPEN',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      lost_item_id TEXT NOT NULL,
      found_item_id TEXT NOT NULL,
      overall_score REAL NOT NULL,
      text_score REAL NOT NULL,
      image_score REAL NOT NULL,
      location_score REAL NOT NULL,
      time_score REAL NOT NULL,
      explanation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PROPOSED',
      verification_questions_json TEXT DEFAULT '[]',
      verification_answers_json TEXT DEFAULT '[]',
      verification_score REAL DEFAULT 0,
      verification_feedback TEXT DEFAULT '',
      handoff_code TEXT DEFAULT '',
      handoff_location TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(lost_item_id, found_item_id),
      FOREIGN KEY(lost_item_id) REFERENCES items(id) ON DELETE CASCADE,
      FOREIGN KEY(found_item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      recipient_name TEXT NOT NULL,
      recipient_contact TEXT NOT NULL,
      item_id TEXT,
      match_id TEXT,
      channel TEXT NOT NULL DEFAULT 'in_app',
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_traces (
      id TEXT PRIMARY KEY,
      trace_group_id TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      stage TEXT NOT NULL,
      item_id TEXT,
      match_id TEXT,
      summary TEXT NOT NULL,
      payload_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);

  dbInstance = db;
  return db;
}

function getDb() {
  if (!dbInstance) {
    return initDb();
  }
  return dbInstance;
}

function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function parseItem(row) {
  if (!row) return null;
  let aiAttributes = {};
  try {
    aiAttributes = JSON.parse(row.ai_attributes_json || '{}');
  } catch {
    aiAttributes = {};
  }
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    category: row.category,
    description: row.description,
    locationId: row.location_id,
    locationName: row.location_name,
    eventTimestamp: row.event_timestamp,
    reporterName: row.reporter_name,
    reporterContact: row.reporter_contact,
    imageData: row.image_data,
    privateDetails: row.private_details,
    aiAttributes,
    status: row.status,
    createdAt: row.created_at,
  };
}

function parseMatch(row) {
  if (!row) return null;
  let questions = [];
  let answers = [];
  try {
    questions = JSON.parse(row.verification_questions_json || '[]');
  } catch {
    questions = [];
  }
  try {
    answers = JSON.parse(row.verification_answers_json || '[]');
  } catch {
    answers = [];
  }
  return {
    id: row.id,
    lostItemId: row.lost_item_id,
    foundItemId: row.found_item_id,
    overallScore: row.overall_score,
    textScore: row.text_score,
    imageScore: row.image_score,
    locationScore: row.location_score,
    timeScore: row.time_score,
    explanation: row.explanation,
    status: row.status,
    verificationQuestions: questions,
    verificationAnswers: answers,
    verificationScore: row.verification_score,
    verificationFeedback: row.verification_feedback,
    handoffCode: row.handoff_code,
    handoffLocation: row.handoff_location,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseNotification(row) {
  if (!row) return null;
  return {
    id: row.id,
    recipientName: row.recipient_name,
    recipientContact: row.recipient_contact,
    itemId: row.item_id,
    matchId: row.match_id,
    channel: row.channel,
    title: row.title,
    message: row.message,
    isRead: Boolean(row.is_read),
    createdAt: row.created_at,
  };
}

function parseTrace(row) {
  if (!row) return null;
  let payload = {};
  try {
    payload = JSON.parse(row.payload_json || '{}');
  } catch {
    payload = {};
  }
  return {
    id: row.id,
    traceGroupId: row.trace_group_id,
    agentName: row.agent_name,
    stage: row.stage,
    itemId: row.item_id,
    matchId: row.match_id,
    summary: row.summary,
    payload,
    createdAt: row.created_at,
  };
}

const queries = {
  insertItem(item) {
    const db = getDb();
    db.prepare(`
      INSERT INTO items (
        id, type, title, category, description, location_id, location_name,
        event_timestamp, reporter_name, reporter_contact, image_data,
        private_details, ai_attributes_json, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.id,
      item.type,
      item.title,
      item.category,
      item.description,
      item.locationId,
      item.locationName,
      item.eventTimestamp,
      item.reporterName,
      item.reporterContact,
      item.imageData || '',
      item.privateDetails || '',
      JSON.stringify(item.aiAttributes || {}),
      item.status || 'OPEN',
      item.createdAt
    );
    return this.getItemById(item.id);
  },

  getItemById(id) {
    const row = getDb().prepare('SELECT * FROM items WHERE id = ?').get(id);
    return parseItem(row);
  },

  listItems(filters = {}) {
    let sql = 'SELECT * FROM items WHERE 1=1';
    const params = [];
    if (filters.type) {
      sql += ' AND type = ?';
      params.push(filters.type);
    }
    if (filters.status) {
      sql += ' AND status = ?';
      params.push(filters.status);
    }
    if (filters.category) {
      sql += ' AND category = ?';
      params.push(filters.category);
    }
    sql += ' ORDER BY created_at DESC';
    const rows = getDb().prepare(sql).all(...params);
    return rows.map(parseItem);
  },

  updateItemStatus(id, status) {
    getDb().prepare('UPDATE items SET status = ? WHERE id = ?').run(status, id);
    return this.getItemById(id);
  },

  updateItemAttributes(id, aiAttributes) {
    getDb().prepare('UPDATE items SET ai_attributes_json = ? WHERE id = ?').run(
      JSON.stringify(aiAttributes || {}),
      id
    );
    return this.getItemById(id);
  },

  deleteItem(id) {
    const db = getDb();
    const existing = this.getItemById(id);
    if (!existing) return null;
    db.prepare('DELETE FROM notifications WHERE item_id = ?').run(id);
    db.prepare('DELETE FROM items WHERE id = ?').run(id);
    return existing;
  },

  upsertMatch(match) {
    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM matches WHERE lost_item_id = ? AND found_item_id = ?')
      .get(match.lostItemId, match.foundItemId);

    if (existing) {
      db.prepare(`
        UPDATE matches SET
          overall_score = ?, text_score = ?, image_score = ?,
          location_score = ?, time_score = ?, explanation = ?,
          updated_at = ?
        WHERE id = ?
      `).run(
        match.overallScore,
        match.textScore,
        match.imageScore,
        match.locationScore,
        match.timeScore,
        match.explanation,
        match.updatedAt,
        existing.id
      );
      return this.getMatchById(existing.id);
    }

    db.prepare(`
      INSERT INTO matches (
        id, lost_item_id, found_item_id, overall_score, text_score, image_score,
        location_score, time_score, explanation, status, verification_questions_json,
        verification_answers_json, verification_score, verification_feedback,
        handoff_code, handoff_location, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      match.id,
      match.lostItemId,
      match.foundItemId,
      match.overallScore,
      match.textScore,
      match.imageScore,
      match.locationScore,
      match.timeScore,
      match.explanation,
      match.status || 'PROPOSED',
      JSON.stringify(match.verificationQuestions || []),
      JSON.stringify(match.verificationAnswers || []),
      match.verificationScore || 0,
      match.verificationFeedback || '',
      match.handoffCode || '',
      match.handoffLocation || '',
      match.createdAt,
      match.updatedAt
    );
    return this.getMatchById(match.id);
  },

  getMatchById(id) {
    const row = getDb().prepare('SELECT * FROM matches WHERE id = ?').get(id);
    return parseMatch(row);
  },

  listMatches() {
    const rows = getDb()
      .prepare('SELECT * FROM matches ORDER BY overall_score DESC, updated_at DESC')
      .all();
    return rows.map(parseMatch);
  },

  updateMatchVerification(id, fields) {
    getDb().prepare(`
      UPDATE matches SET
        status = ?,
        verification_questions_json = ?,
        verification_answers_json = ?,
        verification_score = ?,
        verification_feedback = ?,
        handoff_code = ?,
        handoff_location = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      fields.status,
      JSON.stringify(fields.verificationQuestions || []),
      JSON.stringify(fields.verificationAnswers || []),
      fields.verificationScore ?? 0,
      fields.verificationFeedback || '',
      fields.handoffCode || '',
      fields.handoffLocation || '',
      fields.updatedAt,
      id
    );
    return this.getMatchById(id);
  },

  insertNotification(n) {
    getDb().prepare(`
      INSERT INTO notifications (
        id, recipient_name, recipient_contact, item_id, match_id,
        channel, title, message, is_read, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      n.id,
      n.recipientName,
      n.recipientContact,
      n.itemId || null,
      n.matchId || null,
      n.channel || 'in_app',
      n.title,
      n.message,
      n.isRead ? 1 : 0,
      n.createdAt
    );
    return this.getNotificationById(n.id);
  },

  getNotificationById(id) {
    const row = getDb().prepare('SELECT * FROM notifications WHERE id = ?').get(id);
    return parseNotification(row);
  },

  listNotifications(limit = 50) {
    const rows = getDb()
      .prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?')
      .all(limit);
    return rows.map(parseNotification);
  },

  markNotificationRead(id) {
    getDb().prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(id);
    return this.getNotificationById(id);
  },

  markAllNotificationsRead() {
    getDb().prepare('UPDATE notifications SET is_read = 1 WHERE is_read = 0').run();
    return this.listNotifications(50);
  },

  insertTrace(t) {
    getDb().prepare(`
      INSERT INTO agent_traces (
        id, trace_group_id, agent_name, stage, item_id, match_id,
        summary, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      t.id,
      t.traceGroupId,
      t.agentName,
      t.stage,
      t.itemId || null,
      t.matchId || null,
      t.summary,
      JSON.stringify(t.payload || {}),
      t.createdAt
    );
    return parseTrace(getDb().prepare('SELECT * FROM agent_traces WHERE id = ?').get(t.id));
  },

  listTraces(limit = 60) {
    const rows = getDb()
      .prepare('SELECT * FROM agent_traces ORDER BY created_at DESC LIMIT ?')
      .all(limit);
    return rows.map(parseTrace);
  },

  clearAll() {
    const db = getDb();
    db.exec('DELETE FROM agent_traces; DELETE FROM notifications; DELETE FROM matches; DELETE FROM items;');
  },
};

module.exports = {
  initDb,
  getDb,
  closeDb,
  queries,
};
