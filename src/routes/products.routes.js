import { Router } from 'express';
import { z } from 'zod';
import {
  escapeRegex,
  getCollections,
  isDuplicateKeyError,
  toObjectId,
} from '../config/db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = Router();

const BESTSELLER_LIMIT = 5;

const productBaseSchema = z.object({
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
  images: z
    .array(z.string().trim().min(1).max(500))
    .max(10, 'Maximum 10 images allowed per product')
    .optional(),
});

const productSchema = productBaseSchema.refine((d) => d.mrp >= d.price, {
  message: 'MRP cannot be less than selling price',
  path: ['mrp'],
});

function dedupeImages(list) {
  const seen = new Set();
  const clean = [];
  for (const raw of list || []) {
    const url = String(raw || '').trim();
    if (url && !seen.has(url)) {
      seen.add(url);
      clean.push(url);
    }
  }
  return clean.slice(0, 10);
}

/**
 * Computes per-product sales counts and top bestseller IDs from non-cancelled orders.
 */
async function getSalesSummary(ordersCol) {
  const agg = await ordersCol
    .aggregate([
      { $match: { status: { $ne: 'Cancelled' } } },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.product_id',
          total_sold: { $sum: '$items.quantity' },
        },
      },
      { $match: { total_sold: { $gt: 0 } } },
      { $sort: { total_sold: -1, _id: -1 } },
    ])
    .toArray();

  const salesMap = new Map();
  const topBestsellerIds = new Set();
  agg.forEach((row, idx) => {
    const id = row._id?.toHexString?.() || String(row._id);
    salesMap.set(id, Number(row.total_sold || 0));
    if (idx < BESTSELLER_LIMIT) {
      topBestsellerIds.add(id);
    }
  });
  return { salesMap, topBestsellerIds };
}

async function attachSalesAndImages(docs, ordersCol) {
  if (!docs || docs.length === 0) return [];
  const { salesMap, topBestsellerIds } = await getSalesSummary(ordersCol);

  return docs.map((p) => {
    const id = p._id.toHexString();
    const stored = Array.isArray(p.images) ? p.images : [];
    const images = stored.length > 0 ? stored : p.image_url ? [p.image_url] : [];
    return {
      id,
      sku: p.sku,
      name: p.name,
      category_slug: p.category_slug,
      age_group: p.age_group,
      description: p.description || '',
      price: Number(p.price),
      mrp: Number(p.mrp),
      stock: Number(p.stock),
      total_sold: salesMap.get(id) ?? 0,
      is_bestseller: topBestsellerIds.has(id) ? 1 : 0,
      tint: p.tint || 'bg-oat',
      image_url: p.image_url || images[0] || null,
      images,
      rating: Number(p.rating ?? 4.8),
      reviews_count: Number(p.reviews_count ?? 0),
    };
  });
}

router.get('/', async (req, res, next) => {
  try {
    const { category, age, q, bestseller } = req.query;
    const andFilters = [];

    if (category) {
      andFilters.push({ category_slug: String(category) });
    }
    if (age) {
      const cleanAge = escapeRegex(String(age).trim());
      andFilters.push({
        $or: [
          { age_group: { $regex: cleanAge, $options: 'i' } },
          { age_group: { $regex: '0\\s*[–-]\\s*12', $options: 'i' } },
        ],
      });
    }
    if (q) {
      const term = escapeRegex(String(q).trim());
      andFilters.push({
        $or: [
          { name: { $regex: term, $options: 'i' } },
          { description: { $regex: term, $options: 'i' } },
          { category_slug: { $regex: term, $options: 'i' } },
        ],
      });
    }

    const queryFilter = andFilters.length > 0 ? { $and: andFilters } : {};
    const { products, orders } = await getCollections();
    const rows = await products.find(queryFilter).sort({ _id: -1 }).toArray();
    const enriched = await attachSalesAndImages(rows, orders);

    enriched.sort((a, b) => b.total_sold - a.total_sold || b.id.localeCompare(a.id));
    const filtered = bestseller === 'true' ? enriched.filter((p) => Boolean(p.is_bestseller)) : enriched;
    return res.json({ products: filtered });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }
    const { products, orders } = await getCollections();
    const doc = await products.findOne({ _id: objId });
    if (!doc) {
      return res.status(404).json({ error: 'Product not found' });
    }
    const [product] = await attachSalesAndImages([doc], orders);
    return res.json({ product });
  } catch (err) {
    return next(err);
  }
});

router.post('/', requireAuth, requireAdmin, validate(productSchema), async (req, res, next) => {
  try {
    const { images, is_bestseller: _ignoredBestseller, ...p } = req.body;
    const cleanImages = dedupeImages(images !== undefined ? images : p.image_url ? [p.image_url] : []);
    const primaryImage = cleanImages[0] || null;
    const now = new Date();

    const { products } = await getCollections();
    const doc = {
      sku: p.sku,
      name: p.name,
      category_slug: p.category_slug,
      age_group: p.age_group,
      description: p.description || '',
      price: Number(p.price),
      mrp: Number(p.mrp),
      stock: Number(p.stock),
      tint: p.tint || 'bg-oat',
      image_url: primaryImage,
      images: cleanImages,
      rating: 4.8,
      reviews_count: 0,
      created_at: now,
      updated_at: now,
    };

    const result = await products.insertOne(doc);
    return res.status(201).json({
      product: {
        id: result.insertedId.toHexString(),
        ...p,
        total_sold: 0,
        is_bestseller: 0,
        image_url: primaryImage,
        images: cleanImages,
      },
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'A product with this SKU already exists' });
    }
    return next(err);
  }
});

router.put('/:id', requireAuth, requireAdmin, validate(productBaseSchema.partial()), async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }

    const { images, is_bestseller: _ignoredBestseller, ...rest } = req.body;
    if (rest.price !== undefined && rest.mrp !== undefined && rest.mrp < rest.price) {
      return res.status(400).json({
        error: 'Validation failed',
        details: [{ path: 'mrp', message: 'MRP cannot be less than selling price' }],
      });
    }

    const hasImagesUpdate = images !== undefined;
    const cleanImages = hasImagesUpdate ? dedupeImages(images) : null;
    const hasFields = Object.keys(req.body).length > 0;
    if (!hasFields) {
      return res.status(400).json({ error: 'No fields provided to update' });
    }

    const updateFields = { ...rest, updated_at: new Date() };
    if (hasImagesUpdate) {
      updateFields.images = cleanImages;
      updateFields.image_url = cleanImages[0] || null;
    } else if (rest.image_url !== undefined) {
      updateFields.images = rest.image_url ? [rest.image_url] : [];
    }

    const { products } = await getCollections();
    const result = await products.updateOne({ _id: objId }, { $set: updateFields });
    if (result.matchedCount === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    return res.json({ updated: true, id: objId.toHexString() });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'A product with this SKU already exists' });
    }
    return next(err);
  }
});

router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }
    const { products } = await getCollections();
    const result = await products.deleteOne({ _id: objId });
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }
    return res.json({ deleted: true, id: objId.toHexString() });
  } catch (err) {
    return next(err);
  }
});

export default router;
