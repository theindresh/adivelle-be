import dns from 'node:dns';
import { MongoClient, ObjectId } from 'mongodb';
import dotenv from 'dotenv';

dotenv.config();

const DEFAULT_DB_NAME = 'adivena';

export const COLLECTIONS = {
  USERS: 'users',
  CATEGORIES: 'categories',
  PRODUCTS: 'products',
  ORDERS: 'orders',
  NEWSLETTER_SUBSCRIBERS: 'newsletter_subscribers',
  CONTACT_MESSAGES: 'contact_messages',
  OFFERS: 'offers',
  TESTIMONIALS: 'testimonials',
  STORE_SETTINGS: 'store_settings',
  MEDIA_ASSETS: 'media_assets',
  AGE_GROUPS: 'age_groups',
};

let client = null;
let connectPromise = null;

/**
 * Returns the configured MongoDB database name.
 */
export function getDbName() {
  return (process.env.MONGODB_DB_NAME || process.env.DB_NAME || DEFAULT_DB_NAME).trim();
}

export function configureSrvDnsIfNeeded(uri = '') {
  if (!String(uri).startsWith('mongodb+srv://')) return;
  const servers = dns.getServers();
  const onlyLoopback =
    servers.length > 0 && servers.every((s) => s === '127.0.0.1' || s === '::1');
  if (onlyLoopback) {
    // Windows Node.js c-ares may default to loopback 127.0.0.1 without a local DNS forwarder; fall back for SRV lookups.
    dns.setServers(['8.8.8.8', '1.1.1.1']);
  }
}

/**
 * Returns a shared connected MongoClient singleton tuned for an async Node.js OLTP API on Atlas M0.
 */
export async function getMongoClient() {
  if (connectPromise) return connectPromise;

  const uri = (process.env.MONGODB_URI || '').trim();
  if (!uri) {
    throw new Error('MONGODB_URI is not configured in backend .env');
  }

  configureSrvDnsIfNeeded(uri);

  // Node's async driver handles high concurrency with a modest pool, keeping Atlas M0 connections light.
  const nextClient = new MongoClient(uri, {
    maxPoolSize: 20, // Async I/O concurrency ceiling without exhausting Atlas M0 connection slots
    minPoolSize: 0, // Allow idle sockets to close cleanly on shared clusters
    maxIdleTimeMS: 120000, // Reclaim idle connections after 2 minutes
    connectTimeoutMS: 10000, // Tolerate DNS SRV + TLS handshake latency
    serverSelectionTimeoutMS: 5000, // Fail fast if cluster/network is unreachable
    socketTimeoutMS: 30000, // Prevent hung OLTP reads/writes
  });

  connectPromise = nextClient
    .connect()
    .then(() => {
      client = nextClient;
      return nextClient;
    })
    .catch(async (err) => {
      connectPromise = null;
      client = null;
      await nextClient.close().catch(() => {});
      throw err;
    });

  return connectPromise;
}

/**
 * Returns the active MongoDB Db instance.
 */
export async function getDb() {
  const mongoClient = await getMongoClient();
  return mongoClient.db(getDbName());
}

/**
 * Returns typed collection handles across all Adivena domain collections.
 */
export async function getCollections() {
  const db = await getDb();
  return {
    db,
    users: db.collection(COLLECTIONS.USERS),
    categories: db.collection(COLLECTIONS.CATEGORIES),
    products: db.collection(COLLECTIONS.PRODUCTS),
    orders: db.collection(COLLECTIONS.ORDERS),
    newsletterSubscribers: db.collection(COLLECTIONS.NEWSLETTER_SUBSCRIBERS),
    contactMessages: db.collection(COLLECTIONS.CONTACT_MESSAGES),
    offers: db.collection(COLLECTIONS.OFFERS),
    testimonials: db.collection(COLLECTIONS.TESTIMONIALS),
    storeSettings: db.collection(COLLECTIONS.STORE_SETTINGS),
    mediaAssets: db.collection(COLLECTIONS.MEDIA_ASSETS),
    ageGroups: db.collection(COLLECTIONS.AGE_GROUPS),
  };
}

/**
 * Verifies MongoDB Atlas connectivity via ping command.
 */
export async function testDbConnection() {
  const db = await getDb();
  await db.command({ ping: 1 });
  return true;
}

/**
 * Closes the singleton MongoClient cleanly (used in test teardown and graceful shutdown).
 */
export async function closeDb() {
  const active = client;
  connectPromise = null;
  client = null;
  if (active) {
    await active.close();
  }
}

/**
 * Parses a strict 24-hex ObjectId string or returns null if invalid.
 */
export function toObjectId(value) {
  if (value instanceof ObjectId) return value;
  const raw = String(value || '').trim();
  if (!/^[0-9a-fA-F]{24}$/.test(raw) || !ObjectId.isValid(raw)) {
    return null;
  }
  return new ObjectId(raw);
}

/**
 * Maps a MongoDB document's `_id` into an API-safe string `id` field.
 */
export function serializeDoc(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return {
    id: _id ? _id.toHexString() : doc.id,
    ...rest,
  };
}

/**
 * Escapes special regex metacharacters for safe substring matching.
 */
export function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether a MongoDB error represents a unique-index conflict (E11000).
 */
export function isDuplicateKeyError(err) {
  return err?.code === 11000;
}
