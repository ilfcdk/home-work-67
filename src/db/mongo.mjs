// src/db/mongo.mjs
// Підключення до MongoDB Atlas без mongoose + утиліти для _id/ObjectId
import { MongoClient, ObjectId } from 'mongodb';

let _client = null;
let _db = null;

/**
 * Підключення до MongoDB (singleton)
 */
export async function connectMongo(uri, dbName) {
  if (_client && _db) return _db;
  if (!uri) {
    console.warn('[mongo] MONGODB_URI is not set. Mongo routes may fail.');
    return null;
  }
  _client = new MongoClient(uri, { ignoreUndefined: true });
  await _client.connect();
  _db = _client.db(dbName || 'express_app');
  console.log(`[mongo] connected to db: ${_db.databaseName}`);
  return _db;
}

export function getDb() {
  return _db;
}

/**
 * Отримати колекцію за назвою
 */
export function getCollection(name) {
  if (!_db) return null;
  return _db.collection(name);
}

/**
 * Перевірка, чи значення схоже на рядковий ObjectId
 */
function looksLikeObjectIdString(v) {
  return typeof v === 'string' && /^[0-9a-fA-F]{24}$/.test(v);
}

/**
 * Рекурсивно перетворює поля "_id" та масиви $in/$nin/$all, що містять рядкові ObjectId,
 * у справжні ObjectId. Працює і з вкладеними об'єктами/масивами.
 */
export function normalizeFilterIds(input) {
  if (Array.isArray(input)) {
    return input.map(normalizeFilterIds);
  }
  if (input && typeof input === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      if (k === '_id') {
        if (Array.isArray(v)) {
          out[k] = v.map(x => looksLikeObjectIdString(x) ? new ObjectId(x) : x);
        } else if (v && typeof v === 'object') {
          // Обробити варіанти {_id: {$in:[...]}}, {$nin: [...]}, {$all:[...]}
          const sub = {};
          for (const [op, val] of Object.entries(v)) {
            if (Array.isArray(val) && (op === '$in' || op === '$nin' || op === '$all')) {
              sub[op] = val.map(x => looksLikeObjectIdString(x) ? new ObjectId(x) : x);
            } else {
              sub[op] = normalizeFilterIds(val);
            }
          }
          out[k] = sub;
        } else if (looksLikeObjectIdString(v)) {
          out[k] = new ObjectId(v);
        } else {
          out[k] = normalizeFilterIds(v);
        }
      } else if (k === '$in' || k === '$nin' || k === '$all') {
        out[k] = Array.isArray(v) ? v.map(x => looksLikeObjectIdString(x) ? new ObjectId(x) : normalizeFilterIds(x)) : v;
      } else {
        out[k] = normalizeFilterIds(v);
      }
    }
    return out;
  }
  return input;
}

/**
 * Проста валідація replacement для replaceOne:
 * не повинно бути операторів типу $set — має бути "повний документ"
 */
export function assertNoOperators(doc) {
  if (!doc || typeof doc !== 'object') return;
  for (const key of Object.keys(doc)) {
    if (key.startsWith('$')) {
      throw new Error('replacement must be a full document (no update operators like $set)');
    }
  }
}

/**
 * Акуратне закриття клієнта (на випадок потреби)
 */
export async function closeMongo() {
  if (_client) {
    await _client.close();
    _client = null;
    _db = null;
  }
}
