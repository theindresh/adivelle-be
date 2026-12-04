import { Router } from 'express';
import { z } from 'zod';
import {
  getCollections,
  isDuplicateKeyError,
  serializeDoc,
  toObjectId,
} from '../config/db.js';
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
  image_url: z.string().trim().max(500).optional().nullable().default(null),
});

const ageGroupSchema = z.object({
  slug: z.string().trim().min(2).max(60).toLowerCase(),
  query: z.string().trim().min(1).max(60),
  title: z.string().trim().min(2).max(100),
  subtitle: z.string().trim().max(160).optional().default(''),
  bg_class: z.string().trim().max(60).optional().default('bg-[#F7F1E7]'),
  image_url: z.string().trim().max(500).optional().nullable().default(null),
  sort_order: z.coerce.number().int().min(0).max(999).optional().default(0),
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

const settingsSchema = z.record(
  z.string().trim().min(1).max(80),
  z.string().trim().max(500)
);

// Public Storefront Endpoints
router.get('/categories', async (_req, res, next) => {
  try {
    const { categories, products } = await getCollections();
    const [catDocs, counts] = await Promise.all([
      categories.find().sort({ _id: 1 }).toArray(),
      products
        .aggregate([{ $group: { _id: '$category_slug', item_count: { $sum: 1 } } }])
        .toArray(),
    ]);

    const countMap = new Map(counts.map((c) => [c._id, Number(c.item_count || 0)]));
    const list = catDocs.map((c) => ({
      id: c._id.toHexString(),
      slug: c.slug,
      name: c.name,
      tint: c.tint,
      description: c.description || '',
      image_url: c.image_url || null,
      item_count: countMap.get(c.slug) ?? 0,
    }));

    return res.json({ categories: list });
  } catch (err) {
    return next(err);
  }
});

router.get('/age-groups', async (_req, res, next) => {
  try {
    const { ageGroups } = await getCollections();
    const rows = await ageGroups.find().sort({ sort_order: 1, _id: 1 }).toArray();
    return res.json({
      ageGroups: rows.map((a) => ({
        id: a._id.toHexString(),
        slug: a.slug,
        query: a.query,
        title: a.title,
        subtitle: a.subtitle || '',
        bg_class: a.bg_class || 'bg-[#F7F1E7]',
        image_url: a.image_url || null,
        sort_order: Number(a.sort_order ?? 0),
      })),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/testimonials', async (_req, res, next) => {
  try {
    const { testimonials } = await getCollections();
    const rows = await testimonials.find().sort({ _id: 1 }).toArray();
    return res.json({
      testimonials: rows.map((t) => ({
        id: t._id.toHexString(),
        name: t.author_name,
        initials: t.initials,
        rating: Number(t.rating),
        quote: t.quote,
      })),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/offers', async (_req, res, next) => {
  try {
    const { offers } = await getCollections();
    const rows = await offers.find({ is_active: true }).sort({ _id: -1 }).toArray();
    return res.json({ offers: rows.map(serializeDoc) });
  } catch (err) {
    return next(err);
  }
});

router.post('/offers/validate', validate(validateOfferSchema), async (req, res, next) => {
  try {
    const { offers } = await getCollections();
    const offer = await offers.findOne({ code: req.body.code, is_active: true });
    if (!offer) {
      return res.status(404).json({ error: 'Invalid or expired offer code' });
    }
    return res.json({
      valid: true,
      offer: {
        id: offer._id.toHexString(),
        badge: offer.badge,
        code: offer.code,
        title: offer.title,
        description: offer.description || '',
        discount_percent: Number(offer.discount_percent),
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/settings', async (_req, res, next) => {
  try {
    const { storeSettings } = await getCollections();
    const rows = await storeSettings.find().toArray();
    const settings = Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
    return res.json({ settings });
  } catch (err) {
    return next(err);
  }
});

router.post('/contact', validate(contactSchema), async (req, res, next) => {
  try {
    const { name, email, phone, subject, message } = req.body;
    const { contactMessages } = await getCollections();
    const result = await contactMessages.insertOne({
      name,
      email,
      phone_encrypted: encrypt(phone || null),
      subject,
      message,
      status: 'New',
      created_at: new Date(),
    });
    sendContactConfirmationEmail({ to: email, name, subject });
    return res.status(201).json({
      id: result.insertedId.toHexString(),
      message: 'Thank you for reaching out! Our team will respond within 24 hours.',
    });
  } catch (err) {
    return next(err);
  }
});

// Admin Endpoints
router.get('/admin/dashboard', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const { orders, products, users } = await getCollections();

    const [revAgg, productsCount, customersCount, recentOrderDocs, lowStockDocs] =
      await Promise.all([
        orders
          .aggregate([
            { $match: { status: { $ne: 'Cancelled' } } },
            { $group: { _id: null, revenue: { $sum: '$total' }, order_count: { $sum: 1 } } },
          ])
          .toArray(),
        products.countDocuments(),
        users.countDocuments({ role: 'customer' }),
        orders.find().sort({ _id: -1 }).limit(5).toArray(),
        products
          .find({}, { projection: { sku: 1, name: 1, category_slug: 1, price: 1, stock: 1 } })
          .sort({ stock: 1, _id: 1 })
          .limit(5)
          .toArray(),
      ]);

    const userIds = [...new Set(recentOrderDocs.map((o) => o.user_id).filter(Boolean))];
    const userDocs = userIds.length
      ? await users.find({ _id: { $in: userIds } }, { projection: { name: 1 } }).toArray()
      : [];
    const userMap = new Map(userDocs.map((u) => [u._id.toHexString(), u.name]));

    const recentOrders = recentOrderDocs.map((o) => ({
      id: o._id.toHexString(),
      order_number: o.order_number,
      customer_name: userMap.get(o.user_id?.toHexString?.() || '') || 'Customer',
      total: Number(o.total),
      status: o.status,
      created_at: o.created_at,
    }));

    const inventoryWatch = lowStockDocs.map((p) => ({
      id: p._id.toHexString(),
      sku: p.sku,
      name: p.name,
      category_slug: p.category_slug,
      price: Number(p.price),
      stock: Number(p.stock),
    }));

    const statsRow = revAgg[0] || { revenue: 0, order_count: 0 };
    return res.json({
      stats: {
        revenue: Number(statsRow.revenue || 0),
        ordersCount: Number(statsRow.order_count || 0),
        productsCount: Number(productsCount),
        customersCount: Number(customersCount),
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
    const { users, orders } = await getCollections();
    const [custDocs, orderStats] = await Promise.all([
      users.find({ role: 'customer' }).sort({ _id: -1 }).toArray(),
      orders
        .aggregate([
          {
            $group: {
              _id: '$user_id',
              orders_count: { $sum: 1 },
              total_spent: { $sum: '$total' },
            },
          },
        ])
        .toArray(),
    ]);

    const statsMap = new Map(orderStats.map((s) => [s._id?.toHexString?.() || '', s]));
    const customers = custDocs.map((c) => {
      const id = c._id.toHexString();
      const s = statsMap.get(id) || { orders_count: 0, total_spent: 0 };
      return {
        id,
        name: c.name,
        email: c.email,
        avatarUrl: c.avatar_url || null,
        phone: decrypt(c.phone_encrypted),
        address: decrypt(c.address_encrypted) || 'India',
        ordersCount: Number(s.orders_count || 0),
        totalSpent: Number(s.total_spent || 0),
        createdAt: c.created_at,
      };
    });

    return res.json({ customers });
  } catch (err) {
    return next(err);
  }
});

router.get('/admin/messages', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const { contactMessages } = await getCollections();
    const rows = await contactMessages.find().sort({ _id: -1 }).toArray();
    const messages = rows.map((m) => ({
      id: m._id.toHexString(),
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
    const { slug, name, tint, description, image_url } = req.body;
    const { categories } = await getCollections();
    const result = await categories.insertOne({
      slug,
      name,
      tint,
      description,
      image_url: image_url || null,
      created_at: new Date(),
    });
    return res.status(201).json({
      id: result.insertedId.toHexString(),
      slug,
      name,
      tint,
      description,
      image_url: image_url || null,
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'Category slug already exists' });
    }
    return next(err);
  }
});

router.patch('/admin/categories/:id', requireAuth, requireAdmin, validate(categorySchema.partial()), async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid category ID' });
    }
    const updates = {};
    for (const key of ['slug', 'name', 'tint', 'description', 'image_url']) {
      if (req.body[key] !== undefined) updates[key] = req.body[key] === '' ? null : req.body[key];
    }
    const { categories } = await getCollections();
    const updated = await categories.findOneAndUpdate(
      { _id: objId },
      { $set: updates },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return res.status(404).json({ error: 'Category not found' });
    }
    return res.json({ category: serializeDoc(updated) });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'Category slug already exists' });
    }
    return next(err);
  }
});

router.delete('/admin/categories/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid category ID' });
    }
    const { categories } = await getCollections();
    const result = await categories.deleteOne({ _id: objId });
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Category not found' });
    }
    return res.json({ deleted: true, id: objId.toHexString() });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/age-groups', requireAuth, requireAdmin, validate(ageGroupSchema), async (req, res, next) => {
  try {
    const { slug, query, title, subtitle, bg_class, image_url, sort_order } = req.body;
    const { ageGroups } = await getCollections();
    const result = await ageGroups.insertOne({
      slug,
      query,
      title,
      subtitle,
      bg_class,
      image_url: image_url || null,
      sort_order: Number(sort_order ?? 0),
      created_at: new Date(),
    });
    return res.status(201).json({
      ageGroup: {
        id: result.insertedId.toHexString(),
        slug,
        query,
        title,
        subtitle,
        bg_class,
        image_url: image_url || null,
        sort_order: Number(sort_order ?? 0),
      },
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'Age group slug already exists' });
    }
    return next(err);
  }
});

router.patch('/admin/age-groups/:id', requireAuth, requireAdmin, validate(ageGroupSchema.partial()), async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid age group ID' });
    }
    const updates = {};
    for (const key of ['slug', 'query', 'title', 'subtitle', 'bg_class', 'image_url', 'sort_order']) {
      if (req.body[key] !== undefined) {
        updates[key] = key === 'image_url' && req.body[key] === '' ? null : req.body[key];
      }
    }
    const { ageGroups } = await getCollections();
    const updated = await ageGroups.findOneAndUpdate(
      { _id: objId },
      { $set: updates },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return res.status(404).json({ error: 'Age group not found' });
    }
    return res.json({ ageGroup: serializeDoc(updated) });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'Age group slug already exists' });
    }
    return next(err);
  }
});

router.delete('/admin/age-groups/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid age group ID' });
    }
    const { ageGroups } = await getCollections();
    const result = await ageGroups.deleteOne({ _id: objId });
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Age group not found' });
    }
    return res.json({ deleted: true, id: objId.toHexString() });
  } catch (err) {
    return next(err);
  }
});

router.get('/admin/offers', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const { offers } = await getCollections();
    const rows = await offers.find().sort({ _id: -1 }).toArray();
    return res.json({ offers: rows.map(serializeDoc) });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/offers', requireAuth, requireAdmin, validate(offerSchema), async (req, res, next) => {
  try {
    const { badge, code, title, description, discount_percent, is_active } = req.body;
    const { offers } = await getCollections();
    const result = await offers.insertOne({
      badge,
      code,
      title,
      description,
      discount_percent: Number(discount_percent),
      is_active: Boolean(is_active),
      created_at: new Date(),
    });
    return res.status(201).json({
      id: result.insertedId.toHexString(),
      badge,
      code,
      title,
      description,
      discount_percent: Number(discount_percent),
      is_active: Boolean(is_active),
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'An offer with this code already exists' });
    }
    return next(err);
  }
});

router.patch('/admin/offers/:id', requireAuth, requireAdmin, validate(offerSchema.partial()), async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid offer ID' });
    }
    const entries = Object.entries(req.body);
    if (entries.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const updateFields = Object.fromEntries(
      entries.map(([k, v]) => [k, k === 'is_active' ? Boolean(v) : v])
    );

    const { offers } = await getCollections();
    const result = await offers.updateOne({ _id: objId }, { $set: updateFields });
    if (result.matchedCount === 0) {
      return res.status(404).json({ error: 'Offer not found' });
    }
    return res.json({ updated: true, id: objId.toHexString() });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'An offer with this code already exists' });
    }
    return next(err);
  }
});

router.delete('/admin/offers/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid offer ID' });
    }
    const { offers } = await getCollections();
    const result = await offers.deleteOne({ _id: objId });
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Offer not found' });
    }
    return res.json({ deleted: true, id: objId.toHexString() });
  } catch (err) {
    return next(err);
  }
});

router.put('/admin/settings', requireAuth, requireAdmin, validate(settingsSchema), async (req, res, next) => {
  try {
    const { storeSettings } = await getCollections();
    const entries = Object.entries(req.body);
    const now = new Date();
    for (const [k, v] of entries) {
      await storeSettings.updateOne(
        { setting_key: k },
        { $set: { setting_key: k, setting_value: v, updated_at: now } },
        { upsert: true }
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
      fromEmail: process.env.SENDGRID_FROM_EMAIL || 'support@adivena.com',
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
      subject: 'Adivena SendGrid Test Email',
      html: `<p>Your SendGrid integration with <strong>support@adivena.com</strong> is working cleanly!</p>`,
    });
    if (!result.sent) {
      return res.status(503).json({
        error: 'SendGrid is not configured yet. Replace SENDGRID_API_KEY in backend .env with a valid SG.* key.',
      });
    }
    return res.json({ sent: true, to: req.body.to });
  } catch (err) {
    return next(err);
  }
});

export default router;
