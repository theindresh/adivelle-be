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
      products,
      orders,
      offers,
      testimonials,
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

    // Seed default products only when collection is empty
    const productCount = await products.countDocuments();
    if (productCount === 0) {
      const defaultProducts = [
        {
          sku: 'ADV-101',
          name: 'Muslin Swaddle Set (3 Pack)',
          category_slug: 'nursery',
          age_group: '0 – 3 Months',
          description: '100% organic breathable cotton muslin wraps with gentle botanical prints.',
          price: 699,
          mrp: 999,
          stock: 42,
          tint: 'bg-oat',
          image_url: '/images/prod-swaddle.jpg',
          images: ['/images/prod-swaddle.jpg'],
          rating: 4.9,
          reviews_count: 642,
          created_at: now,
          updated_at: now,
        },
        {
          sku: 'ADV-102',
          name: 'Cotton Romper – Bear Print',
          category_slug: 'clothing',
          age_group: '3 – 6 Months',
          description: 'Ultra-soft combed cotton romper with snap buttons for easy diaper changes.',
          price: 549,
          mrp: 799,
          stock: 18,
          tint: 'bg-blush',
          image_url: null,
          images: [],
          rating: 4.8,
          reviews_count: 421,
          created_at: now,
          updated_at: now,
        },
        {
          sku: 'ADV-103',
          name: 'Anti-Colic Feeding Bottle (2 Pack)',
          category_slug: 'feeding',
          age_group: '0 – 6 Months',
          description: 'BPA-free ergonomic bottles with dual-vent anti-colic silicone nipples.',
          price: 799,
          mrp: 1099,
          stock: 14,
          tint: 'bg-butter',
          image_url: null,
          images: [],
          rating: 4.9,
          reviews_count: 1200,
          created_at: now,
          updated_at: now,
        },
        {
          sku: 'ADV-104',
          name: 'Hooded Baby Towel',
          category_slug: 'bath-care',
          age_group: '0 – 12 Months',
          description: 'Plush bamboo-cotton hooded towel that keeps baby warm right after bath.',
          price: 649,
          mrp: 1099,
          stock: 29,
          tint: 'bg-sage-light',
          image_url: null,
          images: [],
          rating: 4.8,
          reviews_count: 365,
          created_at: now,
          updated_at: now,
        },
        {
          sku: 'ADV-105',
          name: 'Silicone Teether – Bunny',
          category_slug: 'toys',
          age_group: '3 – 9 Months',
          description: 'Food-grade BPA-free textured silicone teether designed for tiny hands.',
          price: 399,
          mrp: 549,
          stock: 22,
          tint: 'bg-blush',
          image_url: null,
          images: [],
          rating: 4.7,
          reviews_count: 298,
          created_at: now,
          updated_at: now,
        },
        {
          sku: 'ADV-106',
          name: 'Organic Muslin Nappy Set (6 Pack)',
          category_slug: 'diapering',
          age_group: '0 – 6 Months',
          description: 'Reusable, highly absorbent multi-layer muslin cloth nappies.',
          price: 499,
          mrp: 699,
          stock: 34,
          tint: 'bg-oat',
          image_url: null,
          images: [],
          rating: 4.8,
          reviews_count: 184,
          created_at: now,
          updated_at: now,
        },
      ];
      await products.insertMany(defaultProducts);
    }

    // Seed testimonials when empty
    const testimonialCount = await testimonials.countDocuments();
    if (testimonialCount === 0) {
      await testimonials.insertMany([
        {
          author_name: 'Priya S.',
          initials: 'PS',
          rating: 5,
          quote: 'Amazing quality! The fabric is so soft and perfect for my newborn. Highly recommended!',
          created_at: now,
        },
        {
          author_name: 'Rahul M.',
          initials: 'RM',
          rating: 5,
          quote: 'Adivena has everything I need for my baby. The feeding bottles and swaddles are excellent.',
          created_at: now,
        },
        {
          author_name: 'Neha K.',
          initials: 'NK',
          rating: 5,
          quote: 'Beautiful products, premium feel and great packaging. Love this brand!',
          created_at: now,
        },
      ]);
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
    ];
    for (const [k, v] of settings) {
      await storeSettings.updateOne(
        { setting_key: k },
        { $setOnInsert: { setting_key: k, setting_value: v, updated_at: now } },
        { upsert: true }
      );
    }

    // Seed initial admin-editable offers only when empty
    const offerCount = await offers.countDocuments();
    if (offerCount === 0) {
      await offers.insertMany([
        {
          badge: 'Launch Offer',
          code: 'ADI10',
          title: 'Flat 10% Off First Order',
          description: 'Use code ADI10 at checkout.',
          discount_percent: 10,
          is_active: true,
          created_at: now,
        },
        {
          badge: 'Bundle Deal',
          code: 'NEWBORN25',
          title: 'Newborn Starter Kit',
          description: 'Save 25% when bundling 6 everyday newborn essentials.',
          discount_percent: 25,
          is_active: true,
          created_at: now,
        },
      ]);
    }

    // Seed default admin & demo customer idempotently
    const adminPass = await bcrypt.hash('Admin@123', 12);
    await users.updateOne(
      { email: 'admin@adivelle.in' },
      {
        $setOnInsert: {
          name: 'Adivena Admin',
          email: 'admin@adivelle.in',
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

    const custPass = await bcrypt.hash('Parent@123', 12);
    await users.updateOne(
      { email: 'priya@example.com' },
      {
        $setOnInsert: {
          name: 'Priya Sharma',
          email: 'priya@example.com',
          password_hash: custPass,
          google_id: null,
          avatar_url: null,
          auth_provider: 'local',
          phone_encrypted: encrypt('+91 98111 22334'),
          address_encrypted: encrypt('42 Green Park, New Delhi'),
          role: 'customer',
          created_at: now,
          updated_at: now,
        },
      },
      { upsert: true }
    );

    // Seed one sample order for tracking demo
    const existingOrder = await orders.findOne({ order_number: 'ORD-8841' });
    if (!existingOrder) {
      const cust = await users.findOne({ email: 'priya@example.com' });
      const swaddle = await products.findOne({ sku: 'ADV-101' });
      if (cust && swaddle) {
        await orders.insertOne({
          order_number: 'ORD-8841',
          user_id: cust._id,
          shipping_address_encrypted: encrypt('42 Green Park, New Delhi'),
          phone_encrypted: encrypt('+91 98111 22334'),
          subtotal: Number(swaddle.price) * 2,
          discount_amount: 0,
          coupon_code: null,
          shipping_fee: 0,
          total: Number(swaddle.price) * 2,
          status: 'Shipped',
          items: [
            {
              product_id: swaddle._id,
              name: swaddle.name,
              quantity: 2,
              unit_price: Number(swaddle.price),
            },
          ],
          created_at: now,
          updated_at: now,
        });
      }
    }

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
