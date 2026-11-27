import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { encrypt } from '../utils/crypto.js';
import { getDbConfig } from './db.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function initDb() {
  const connection = await mysql.createConnection({
    ...getDbConfig(false),
    multipleStatements: true,
  });

  try {
    const sql = await fs.readFile(path.join(__dirname, 'schema.sql'), 'utf8');
    await connection.query(sql);

    // Ensure new columns exist if tables were already created earlier
    const [catCols] = await connection.query("SHOW COLUMNS FROM categories LIKE 'tint'");
    if (catCols.length === 0) {
      await connection.query(
        "ALTER TABLE categories ADD COLUMN tint VARCHAR(50) NOT NULL DEFAULT 'bg-oat'"
      );
    }

    const [cols] = await connection.query("SHOW COLUMNS FROM products LIKE 'tint'");
    if (cols.length === 0) {
      await connection.query(
        "ALTER TABLE products ADD COLUMN tint VARCHAR(50) NOT NULL DEFAULT 'bg-oat', ADD COLUMN image_url VARCHAR(255) NULL"
      );
    }

    const [offerCols] = await connection.query("SHOW COLUMNS FROM offers LIKE 'badge'");
    if (offerCols.length === 0) {
      await connection.query(
        "ALTER TABLE offers ADD COLUMN badge VARCHAR(60) NOT NULL DEFAULT 'Special Offer' AFTER id"
      );
    }

    const [orderCols] = await connection.query("SHOW COLUMNS FROM orders LIKE 'discount_amount'");
    if (orderCols.length === 0) {
      await connection.query(
        'ALTER TABLE orders ADD COLUMN discount_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00 AFTER subtotal, ADD COLUMN coupon_code VARCHAR(40) NULL AFTER discount_amount'
      );
    }

    const [userGoogleCols] = await connection.query("SHOW COLUMNS FROM users LIKE 'google_id'");
    if (userGoogleCols.length === 0) {
      await connection.query(
        `ALTER TABLE users
         MODIFY COLUMN password_hash VARCHAR(255) NULL,
         ADD COLUMN google_id VARCHAR(128) NULL UNIQUE AFTER password_hash,
         ADD COLUMN avatar_url VARCHAR(500) NULL AFTER google_id,
         ADD COLUMN auth_provider ENUM('local', 'google') NOT NULL DEFAULT 'local' AFTER avatar_url`
      );
    }

    // Seed categories
    const categories = [
      ['clothing', 'Clothing', 'bg-blush', 'Gentle organic cotton rompers and daily wear'],
      ['feeding', 'Feeding', 'bg-butter', 'BPA-free bottles and feeding essentials'],
      ['bath-care', 'Bath & Care', 'bg-sage-light', 'Plush bamboo towels and gentle bath care'],
      ['diapering', 'Diapering', 'bg-oat', 'Soft breathable muslin nappies and wipes'],
      ['nursery', 'Nursery', 'bg-linen', 'Organic muslin swaddles and nursery comfort'],
      ['toys', 'Toys', 'bg-blush', 'Food-grade silicone teethers and plush toys'],
    ];
    for (const c of categories) {
      await connection.execute(
        'INSERT IGNORE INTO categories (slug, name, tint, description) VALUES (?, ?, ?, ?)',
        c
      );
    }

    // Seed products
    const products = [
      [
        'ADV-101',
        'Muslin Swaddle Set (3 Pack)',
        'nursery',
        '0 – 3 Months',
        '100% organic breathable cotton muslin wraps with gentle botanical prints.',
        699,
        999,
        42,
        1,
        'bg-oat',
        '/images/prod-swaddle.jpg',
        4.9,
        642,
      ],
      [
        'ADV-102',
        'Cotton Romper – Bear Print',
        'clothing',
        '3 – 6 Months',
        'Ultra-soft combed cotton romper with snap buttons for easy diaper changes.',
        549,
        799,
        18,
        1,
        'bg-blush',
        null,
        4.8,
        421,
      ],
      [
        'ADV-103',
        'Anti-Colic Feeding Bottle (2 Pack)',
        'feeding',
        '0 – 6 Months',
        'BPA-free ergonomic bottles with dual-vent anti-colic silicone nipples.',
        799,
        1099,
        14,
        1,
        'bg-butter',
        null,
        4.9,
        1200,
      ],
      [
        'ADV-104',
        'Hooded Baby Towel',
        'bath-care',
        '0 – 12 Months',
        'Plush bamboo-cotton hooded towel that keeps baby warm right after bath.',
        649,
        1099,
        29,
        1,
        'bg-sage-light',
        null,
        4.8,
        365,
      ],
      [
        'ADV-105',
        'Silicone Teether – Bunny',
        'toys',
        '3 – 9 Months',
        'Food-grade BPA-free textured silicone teether designed for tiny hands.',
        399,
        549,
        22,
        1,
        'bg-blush',
        null,
        4.7,
        298,
      ],
      [
        'ADV-106',
        'Organic Muslin Nappy Set (6 Pack)',
        'diapering',
        '0 – 6 Months',
        'Reusable, highly absorbent multi-layer muslin cloth nappies.',
        499,
        699,
        34,
        0,
        'bg-oat',
        null,
        4.8,
        184,
      ],
    ];
    const [existingProducts] = await connection.query('SELECT COUNT(*) AS cnt FROM products');
    if (existingProducts[0].cnt === 0) {
      for (const p of products) {
        await connection.execute(
          `INSERT INTO products
            (sku, name, category_slug, age_group, description, price, mrp, stock, is_bestseller, tint, image_url, rating, reviews_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          p
        );
      }
    }

    // Seed testimonials
    const [existingTestimonials] = await connection.query('SELECT COUNT(*) AS cnt FROM testimonials');
    if (existingTestimonials[0].cnt === 0) {
      await connection.query(
        `INSERT INTO testimonials (author_name, initials, rating, quote) VALUES
         ('Priya S.', 'PS', 5, 'Amazing quality! The fabric is so soft and perfect for my newborn. Highly recommended!'),
         ('Rahul M.', 'RM', 5, 'Adivélle has everything I need for my baby. The feeding bottles and swaddles are excellent.'),
         ('Neha K.', 'NK', 5, 'Beautiful products, premium feel and great packaging. Love this brand!')`
      );
    }

    // Seed default store settings
    const settings = [
      ['store_name', 'Adivélle Baby Essentials'],
      ['tagline', 'Little Beginnings, Endless Love.'],
      ['free_shipping_threshold', '999'],
      ['standard_shipping_fee', '79'],
      ['support_phone', '+91 98765 43210'],
      ['support_email', 'support@adivelle.com'],
      ['store_location', 'New Delhi, India'],
      ['copyright_year', '2027'],
    ];
    for (const [k, v] of settings) {
      await connection.execute(
        'INSERT IGNORE INTO store_settings (setting_key, setting_value) VALUES (?, ?)',
        [k, v]
      );
    }

    // Seed initial admin-editable offers only if table is empty
    const [existingOffers] = await connection.query('SELECT COUNT(*) AS cnt FROM offers');
    if (existingOffers[0].cnt === 0) {
      await connection.query(
        `INSERT INTO offers (badge, code, title, description, discount_percent, is_active) VALUES
         ('Launch Offer', 'ADI10', 'Flat 10% Off First Order', 'Use code ADI10 at checkout.', 10, 1),
         ('Bundle Deal', 'NEWBORN25', 'Newborn Starter Kit', 'Save 25% when bundling 6 everyday newborn essentials.', 25, 1)`
      );
    }

    // Seed default admin & demo customer
    const adminPass = await bcrypt.hash('Admin@123', 12);
    await connection.execute(
      `INSERT IGNORE INTO users (name, email, password_hash, phone_encrypted, address_encrypted, role)
       VALUES (?, ?, ?, ?, ?, 'admin')`,
      ['Adivélle Admin', 'admin@adivelle.in', adminPass, encrypt('+91 98765 43210'), encrypt('New Delhi, India')]
    );

    const custPass = await bcrypt.hash('Parent@123', 12);
    await connection.execute(
      `INSERT IGNORE INTO users (name, email, password_hash, phone_encrypted, address_encrypted, role)
       VALUES (?, ?, ?, ?, ?, 'customer')`,
      ['Priya Sharma', 'priya@example.com', custPass, encrypt('+91 98111 22334'), encrypt('42 Green Park, New Delhi')]
    );

    // Seed one sample order for tracking demo
    const [custRows] = await connection.execute("SELECT id FROM users WHERE email = 'priya@example.com'");
    const [prodRows] = await connection.execute("SELECT id, price FROM products WHERE sku = 'ADV-101'");
    if (custRows.length > 0 && prodRows.length > 0) {
      const [ordExist] = await connection.execute("SELECT id FROM orders WHERE order_number = 'ORD-8841'");
      if (ordExist.length === 0) {
        const [ordRes] = await connection.execute(
          `INSERT INTO orders (order_number, user_id, shipping_address_encrypted, phone_encrypted, subtotal, shipping_fee, total, status)
           VALUES ('ORD-8841', ?, ?, ?, 1398, 0, 1398, 'Shipped')`,
          [custRows[0].id, encrypt('42 Green Park, New Delhi'), encrypt('+91 98111 22334')]
        );
        await connection.execute(
          'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, 2, ?)',
          [ordRes.insertId, prodRows[0].id, prodRows[0].price]
        );
      }
    }

    console.log('Database "adivelle" initialized and seeded successfully.');
  } finally {
    await connection.end();
  }
}

initDb().catch((err) => {
  console.error('Failed to initialize database:', err.message);
  process.exit(1);
});
