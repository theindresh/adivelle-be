import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { encrypt, decrypt } from '../utils/crypto.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  isEmailConfigured,
  sendContactConfirmationEmail,
  sendEmail,
} from '../services/emailService.js';
import { isMediaConfigured } from '../services/mediaStorage.js';

const router = Router();

const contactSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(190).toLowerCase(),
  phone: z.string().trim().min(7).max(20).optional().or(z.literal('')),
  subject: z.string().trim().min(2).max(180),
  message: z.string().trim().min(5).max(2000),
});

const categorySchema = z.object({
  slug: z.string().trim().min(2).max(80).toLowerCase(),
  name: z.string().trim().min(2).max(100),
  tint: z.string().trim().max(50).optional().default('bg-oat'),
  description: z.string().trim().max(255).optional().default(''),
});

const offerSchema = z.object({
  badge: z.string().trim().min(2).max(60).optional().default('Special Offer'),
  code: z.string().trim().min(3).max(40).toUpperCase(),
  title: z.string().trim().min(3).max(140),
  description: z.string().trim().max(255).optional().default(''),
  discount_percent: z.coerce.number().int().min(1).max(90),
  is_active: z.boolean().optional().default(true),
});

const validateOfferSchema = z.object({
  code: z.string().trim().min(1).max(40).toUpperCase(),
});

const settingsSchema = z.record(z.string().trim().max(255));

// Public Storefront Endpoints
router.get('/categories', async (_req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT c.id, c.slug, c.name, c.tint, c.description, COUNT(p.id) AS item_count
       FROM categories c
       LEFT JOIN products p ON p.category_slug = c.slug
       GROUP BY c.id
       ORDER BY c.id ASC`
    );
    return res.json({ categories: rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/testimonials', async (_req, res, next) => {
  try {
    const [rows] = await pool.execute(
      'SELECT id, author_name AS name, initials, rating, quote FROM testimonials ORDER BY id ASC'
    );
    return res.json({ testimonials: rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/offers', async (_req, res, next) => {
  try {
    const [rows] = await pool.execute(
      'SELECT id, badge, code, title, description, discount_percent, is_active FROM offers WHERE is_active = 1 ORDER BY id DESC'
    );
    return res.json({ offers: rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/offers/validate', validate(validateOfferSchema), async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      'SELECT id, badge, code, title, description, discount_percent FROM offers WHERE UPPER(code) = ? AND is_active = 1',
      [req.body.code]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Invalid or expired offer code' });
    }
    return res.json({ valid: true, offer: rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.get('/settings', async (_req, res, next) => {
  try {
    const [rows] = await pool.execute('SELECT setting_key, setting_value FROM store_settings');
    const settings = Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
    return res.json({ settings });
  } catch (err) {
    return next(err);
  }
});

router.post('/contact', validate(contactSchema), async (req, res, next) => {
  try {
    const { name, email, phone, subject, message } = req.body;
    const [result] = await pool.execute(
      `INSERT INTO contact_messages (name, email, phone_encrypted, subject, message)
       VALUES (?, ?, ?, ?, ?)`,
      [name, email, encrypt(phone || null), subject, message]
    );
    sendContactConfirmationEmail({ to: email, name, subject });
    return res.status(201).json({
      id: result.insertId,
      message: 'Thank you for reaching out! Our team will respond within 24 hours.',
    });
  } catch (err) {
    return next(err);
  }
});

// Admin Endpoints
router.get('/admin/dashboard', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const [[revRow]] = await pool.query(
      "SELECT COALESCE(SUM(total), 0) AS revenue, COUNT(*) AS order_count FROM orders WHERE status != 'Cancelled'"
    );
    const [[prodRow]] = await pool.query('SELECT COUNT(*) AS product_count FROM products');
    const [[custRow]] = await pool.query("SELECT COUNT(*) AS customer_count FROM users WHERE role = 'customer'");
    const [recentOrders] = await pool.query(
      `SELECT o.id, o.order_number, u.name AS customer_name, o.total, o.status, o.created_at
       FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 5`
    );
    const [inventoryWatch] = await pool.query(
      'SELECT id, sku, name, category_slug, price, stock FROM products ORDER BY stock ASC, id ASC LIMIT 5'
    );
    return res.json({
      stats: {
        revenue: Number(revRow.revenue),
        ordersCount: Number(revRow.order_count),
        productsCount: Number(prodRow.product_count),
        customersCount: Number(custRow.customer_count),
      },
      recentOrders,
      inventoryWatch,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/admin/customers', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const [rows] = await pool.query(
      `SELECT u.id, u.name, u.email, u.address_encrypted, COUNT(o.id) AS orders_count,
              COALESCE(SUM(o.total), 0) AS total_spent, u.created_at
       FROM users u
       LEFT JOIN orders o ON o.user_id = u.id
       WHERE u.role = 'customer'
       GROUP BY u.id
       ORDER BY u.id DESC`
    );
    const customers = rows.map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      address: decrypt(c.address_encrypted) || 'India',
      ordersCount: Number(c.orders_count),
      totalSpent: Number(c.total_spent),
      createdAt: c.created_at,
    }));
    return res.json({ customers });
  } catch (err) {
    return next(err);
  }
});

router.get('/admin/messages', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, name, email, phone_encrypted, subject, message, status, created_at FROM contact_messages ORDER BY id DESC'
    );
    const messages = rows.map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      phone: decrypt(m.phone_encrypted),
      subject: m.subject,
      message: m.message,
      status: m.status,
      createdAt: m.created_at,
    }));
    return res.json({ messages });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/categories', requireAuth, requireAdmin, validate(categorySchema), async (req, res, next) => {
  try {
    const { slug, name, tint, description } = req.body;
    const [result] = await pool.execute(
      'INSERT INTO categories (slug, name, tint, description) VALUES (?, ?, ?, ?)',
      [slug, name, tint, description]
    );
    return res.status(201).json({ id: result.insertId, slug, name, tint, description });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Category slug already exists' });
    }
    return next(err);
  }
});

router.delete('/admin/categories/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid category ID' });
    }
    await pool.execute('DELETE FROM categories WHERE id = ?', [id]);
    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
});

router.get('/admin/offers', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, badge, code, title, description, discount_percent, is_active FROM offers ORDER BY id DESC'
    );
    return res.json({ offers: rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/offers', requireAuth, requireAdmin, validate(offerSchema), async (req, res, next) => {
  try {
    const { badge, code, title, description, discount_percent, is_active } = req.body;
    const [result] = await pool.execute(
      'INSERT INTO offers (badge, code, title, description, discount_percent, is_active) VALUES (?, ?, ?, ?, ?, ?)',
      [badge, code, title, description, discount_percent, is_active ? 1 : 0]
    );
    return res.status(201).json({ id: result.insertId, badge, code, title, description, discount_percent, is_active });
  } catch (err) {
    return next(err);
  }
});

router.patch('/admin/offers/:id', requireAuth, requireAdmin, validate(offerSchema.partial()), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid offer ID' });
    }
    const entries = Object.entries(req.body);
    if (entries.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }
    const setClause = entries.map(([k]) => `${k} = ?`).join(', ');
    const values = entries.map(([k, v]) => (k === 'is_active' ? (v ? 1 : 0) : v));
    const [result] = await pool.execute(`UPDATE offers SET ${setClause} WHERE id = ?`, [...values, id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Offer not found' });
    }
    return res.json({ updated: true, id });
  } catch (err) {
    return next(err);
  }
});

router.delete('/admin/offers/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid offer ID' });
    }
    await pool.execute('DELETE FROM offers WHERE id = ?', [id]);
    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
});

router.put('/admin/settings', requireAuth, requireAdmin, validate(settingsSchema), async (req, res, next) => {
  try {
    for (const [k, v] of Object.entries(req.body)) {
      await pool.execute(
        'INSERT INTO store_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
        [k, v]
      );
    }
    return res.json({ updated: true, settings: req.body });
  } catch (err) {
    return next(err);
  }
});

const testEmailSchema = z.object({
  to: z.string().trim().email('Enter a valid email address'),
});

router.get('/admin/integrations', requireAuth, requireAdmin, (_req, res) => {
  res.json({
    media: {
      provider: (process.env.MEDIA_STORAGE_PROVIDER || 'cloudinary').toLowerCase(),
      configured: isMediaConfigured(),
    },
    email: {
      provider: 'sendgrid',
      fromEmail: process.env.SENDGRID_FROM_EMAIL || 'support@adivelle.com',
      configured: isEmailConfigured(),
    },
    googleAuth: {
      configured: Boolean((process.env.GOOGLE_CLIENT_ID || '').trim()),
    },
  });
});

router.post('/admin/test-email', requireAuth, requireAdmin, validate(testEmailSchema), async (req, res, next) => {
  try {
    const result = await sendEmail({
      to: req.body.to,
      subject: 'Adivélle SendGrid Test Email',
      html: `<p>Your SendGrid integration with <strong>support@adivelle.com</strong> is working cleanly!</p>`,
    });
    if (!result.sent) {
      return res.status(503).json({
        error: 'SendGrid is not configured yet. Replace SENDGRID_API_KEY in adivelle-be/.env with a valid SG.* key.',
      });
    }
    return res.json({ sent: true, to: req.body.to });
  } catch (err) {
    return next(err);
  }
});

export default router;
