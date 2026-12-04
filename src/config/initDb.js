import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { encrypt } from '../utils/crypto.js';
import {
  COLLECTIONS,
  closeDb,
  getCollections,
  getDb,
  getDbName,
} from './db.js';
import { COLLECTION_SCHEMAS } from './schemas.js';

dotenv.config();

async function ensureCollectionsAndIndexes(db) {
  const existing = await db.listCollections({}, { nameOnly: true }).toArray();
  const existingNames = new Set(existing.map((c) => c.name));

  for (const [name, spec] of Object.entries(COLLECTION_SCHEMAS)) {
    if (!existingNames.has(name)) {
      await db.createCollection(name, {
        validator: spec.validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    } else {
      await db.command({
        collMod: name,
        validator: spec.validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    const coll = db.collection(name);
    for (const idx of spec.indexes) {
      const { key, ...options } = idx;
      await coll.createIndex(key, options);
    }
  }
}

export async function initDb({ closeAfter = true } = {}) {
  try {
    const db = await getDb();
    await ensureCollectionsAndIndexes(db);

    const {
      users,
      categories,
      storeSettings,
    } = await getCollections();

    const now = new Date();

    // Seed categories
    const defaultCategories = [
      {
        slug: 'clothing',
        name: 'Clothing',
        tint: 'bg-blush',
        description: 'Gentle organic cotton rompers and daily wear',
      },
      {
        slug: 'feeding',
        name: 'Feeding',
        tint: 'bg-butter',
        description: 'BPA-free bottles and feeding essentials',
      },
      {
        slug: 'bath-care',
        name: 'Bath & Care',
        tint: 'bg-sage-light',
        description: 'Plush bamboo towels and gentle bath care',
      },
      {
        slug: 'diapering',
        name: 'Diapering',
        tint: 'bg-oat',
        description: 'Soft breathable muslin nappies and wipes',
      },
      {
        slug: 'nursery',
        name: 'Nursery',
        tint: 'bg-linen',
        description: 'Organic muslin swaddles and nursery comfort',
      },
      {
        slug: 'toys',
        name: 'Toys',
        tint: 'bg-blush',
        description: 'Food-grade silicone teethers and plush toys',
      },
    ];
    for (const c of defaultCategories) {
      await categories.updateOne(
        { slug: c.slug },
        { $setOnInsert: { ...c, created_at: now } },
        { upsert: true }
      );
    }

    // Seed default store settings idempotently
    const settings = [
      ['store_name', 'Adivena Baby Essentials'],
      ['tagline', 'Little Beginnings, Endless Love.'],
      ['free_shipping_threshold', '999'],
      ['standard_shipping_fee', '79'],
      ['support_phone', '+91 98765 43210'],
      ['support_email', 'support@adivena.com'],
      ['store_location', 'New Delhi, India'],
      ['copyright_year', '2027'],
      ['logo_url', ''],
      ['favicon_url', ''],
      ['hero_image_url', ''],
      ['kit_image_url', ''],
      ['newsletter_image_url', ''],
      ['age_0_3m_image_url', ''],
      ['age_3_6m_image_url', ''],
      ['age_6_9m_image_url', ''],
      ['age_9_12m_image_url', ''],
    ];
    for (const [k, v] of settings) {
      await storeSettings.updateOne(
        { setting_key: k },
        { $setOnInsert: { setting_key: k, setting_value: v, updated_at: now } },
        { upsert: true }
      );
    }

    // Seed default admin idempotently
    const adminPass = await bcrypt.hash('2027@advena', 12);
    await users.updateOne(
      { email: 'admin@adivena.com' },
      {
        $setOnInsert: {
          name: 'Adivena Admin',
          email: 'admin@adivena.com',
          password_hash: adminPass,
          google_id: null,
          avatar_url: null,
          auth_provider: 'local',
          phone_encrypted: encrypt('+91 98765 43210'),
          address_encrypted: encrypt('New Delhi, India'),
          role: 'admin',
          created_at: now,
          updated_at: now,
        },
      },
      { upsert: true }
    );

    console.log(
      `MongoDB database "${getDbName()}" initialized across ${Object.keys(COLLECTIONS).length} collections successfully.`
    );
  } finally {
    if (closeAfter) {
      await closeDb();
    }
  }
}

const isMain = process.argv[1] && process.argv[1].endsWith('initDb.js');
if (isMain) {
  initDb().catch((err) => {
    console.error('MongoDB initialization failed:', err);
    process.exit(1);
  });
}
