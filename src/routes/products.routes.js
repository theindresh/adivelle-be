import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = Router();

const productSchema = z.object({
  sku: z.string().trim().min(2, 'SKU is required').max(64),
  name: z.string().trim().min(2, 'Product name is required').max(180),
  category_slug: z.string().trim().min(2).max(80),
  age_group: z.string().trim().min(2).max(50),
  description: z.string().trim().max(2000).optional().default(''),
  price: z.coerce.number().positive('Price must be greater than 0'),
  mrp: z.coerce.number().positive('MRP must be greater than 0'),
  stock: z.coerce.number().int().min(0).default(0),
  is_bestseller: z.boolean().optional().default(false),
  tint: z.string().trim().max(50).optional().default('bg-oat'),
  image_url: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

router.get('/', async (req, res, next) => {
  try {
    const { category, age, q, bestseller } = req.query;
    const conditions = [];
    const params = [];

    if (category) {
      conditions.push('category_slug = ?');
      params.push(String(category));
    }
    if (age) {
      const cleanAge = String(age).trim();
      conditions.push('(age_group LIKE ? OR age_group LIKE ?)');
      params.push(`%${cleanAge}%`, '%0 – 12%');
    }
    if (bestseller === 'true') {
      conditions.push('is_bestseller = 1');
    }
    if (q) {
      conditions.push('(name LIKE ? OR description LIKE ? OR category_slug LIKE ?)');
      const term = `%${String(q)}%`;
      params.push(term, term, term);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [rows] = await pool.execute(
      `SELECT id, sku, name, category_slug, age_group, description, price, mrp, stock,
              is_bestseller, tint, image_url, rating, reviews_count
       FROM products ${where} ORDER BY is_bestseller DESC, id DESC`,
      params
    );
    return res.json({ products: rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }
    const [rows] = await pool.execute('SELECT * FROM products WHERE id = ?', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }
    return res.json({ product: rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.post('/', requireAuth, requireAdmin, validate(productSchema), async (req, res, next) => {
  try {
    const p = req.body;
    const [result] = await pool.execute(
      `INSERT INTO products (sku, name, category_slug, age_group, description, price, mrp, stock, is_bestseller, tint, image_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.sku,
        p.name,
        p.category_slug,
        p.age_group,
        p.description,
        p.price,
        p.mrp,
        p.stock,
        p.is_bestseller ? 1 : 0,
        p.tint,
        p.image_url,
      ]
    );
    return res.status(201).json({ product: { id: result.insertId, ...p } });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'A product with this SKU already exists' });
    }
    return next(err);
  }
});

router.put('/:id', requireAuth, requireAdmin, validate(productSchema.partial()), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }

    const fields = Object.entries(req.body);
    if (fields.length === 0) {
      return res.status(400).json({ error: 'No fields provided to update' });
    }

    const setClause = fields.map(([k]) => `${k} = ?`).join(', ');
    const values = fields.map(([k, v]) => (k === 'is_bestseller' ? (v ? 1 : 0) : v));

    const [result] = await pool.execute(`UPDATE products SET ${setClause} WHERE id = ?`, [...values, id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }
    return res.json({ updated: true, id });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'A product with this SKU already exists' });
    }
    return next(err);
  }
});

router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }
    const [result] = await pool.execute('DELETE FROM products WHERE id = ?', [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }
    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
});

export default router;
