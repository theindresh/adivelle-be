import { Router } from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import {
  getCollections,
  isDuplicateKeyError,
  toObjectId,
} from '../config/db.js';
import { encrypt, decrypt } from '../utils/crypto.js';
import { signToken, requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { sendWelcomeEmail } from '../services/emailService.js';
import { uploadImageBuffer, deleteMediaAsset } from '../services/mediaStorage.js';

const router = Router();
const googleClient = new OAuth2Client();

const AVATAR_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    if (AVATAR_MIME.has(file.mimetype)) return cb(null, true);
    const err = new Error('Only JPEG, PNG, WebP, and GIF images are allowed');
    err.statusCode = 400;
    return cb(err);
  },
});

function runAvatarMulter(req, res, next) {
  avatarUpload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        err.statusCode = 400;
        err.message = 'Profile photo must be 5MB or smaller';
      }
      return next(err);
    }
    return next();
  });
}

const registerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(120),
  email: z
    .string()
    .trim()
    .email('Enter a valid email address')
    .max(190)
    .toLowerCase(),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128),
  phone: z
    .string()
    .trim()
    .min(7, 'Phone number must be at least 7 digits')
    .max(20)
    .optional()
    .or(z.literal('')),
  address: z
    .string()
    .trim()
    .min(5, 'Address must be at least 5 characters')
    .max(500)
    .optional()
    .or(z.literal('')),
});

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').toLowerCase(),
  password: z.string().min(1, 'Password is required'),
});

const googleAuthSchema = z.object({
  credential: z.string().min(10, 'Google credential token is required'),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(120),
  phone: z.string().trim().min(7, 'Phone number must be at least 7 digits').max(20).optional().or(z.literal('')),
  address: z.string().trim().min(5, 'Address must be at least 5 characters').max(500).optional().or(z.literal('')),
});

function formatAuthUser(doc, overrides = {}) {
  return {
    id: doc._id.toHexString(),
    name: overrides.name ?? doc.name,
    email: doc.email,
    role: doc.role,
    avatarUrl: overrides.avatarUrl !== undefined ? overrides.avatarUrl : (doc.avatar_url || null),
    authProvider: doc.auth_provider,
    phone: decrypt(doc.phone_encrypted),
    address: decrypt(doc.address_encrypted),
  };
}

router.post('/register', validate(registerSchema), async (req, res, next) => {
  try {
    const { name, email, password, phone, address } = req.body;
    const { users } = await getCollections();

    const existing = await users.findOne({ email }, { projection: { _id: 1 } });
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const cleanPhone = phone ? phone.trim() : null;
    const cleanAddress = address ? address.trim() : null;
    const now = new Date();

    const result = await users.insertOne({
      name,
      email,
      password_hash: passwordHash,
      google_id: null,
      avatar_url: null,
      auth_provider: 'local',
      phone_encrypted: encrypt(cleanPhone),
      address_encrypted: encrypt(cleanAddress),
      role: 'customer',
      created_at: now,
      updated_at: now,
    });

    const user = {
      id: result.insertedId.toHexString(),
      name,
      email,
      role: 'customer',
      authProvider: 'local',
      avatarUrl: null,
    };
    const token = signToken(user);
    sendWelcomeEmail({ to: email, name });

    return res.status(201).json({
      token,
      user: {
        ...user,
        phone: cleanPhone,
        address: cleanAddress,
      },
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    return next(err);
  }
});

router.post('/login', validate(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const { users } = await getCollections();

    const userRow = await users.findOne({ email });
    if (!userRow) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (!userRow.password_hash) {
      return res.status(400).json({
        error: 'This account uses Google Sign-In. Please continue with Google.',
      });
    }

    const valid = await bcrypt.compare(password, userRow.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = formatAuthUser(userRow);
    const token = signToken(user);
    return res.json({ token, user });
  } catch (err) {
    return next(err);
  }
});

router.post('/google', validate(googleAuthSchema), async (req, res, next) => {
  try {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      return res.status(503).json({
        error: 'Google Sign-In is not configured on the server yet (missing GOOGLE_CLIENT_ID).',
      });
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: req.body.credential,
      audience: clientId,
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.email || !payload.email_verified) {
      return res.status(401).json({ error: 'Unverified Google account' });
    }

    const googleId = payload.sub;
    const email = payload.email.toLowerCase();
    const name = payload.name || email.split('@')[0];
    const avatarUrl = payload.picture || null;

    const { users } = await getCollections();
    const existing = await users.findOne({ $or: [{ google_id: googleId }, { email }] });

    let userObj;
    if (existing) {
      if (!existing.google_id || existing.avatar_url !== avatarUrl) {
        await users.updateOne(
          { _id: existing._id },
          { $set: { google_id: googleId, avatar_url: avatarUrl, updated_at: new Date() } }
        );
      }
      userObj = formatAuthUser(existing, { avatarUrl: avatarUrl || existing.avatar_url });
    } else {
      const now = new Date();
      const result = await users.insertOne({
        name,
        email,
        password_hash: null,
        google_id: googleId,
        avatar_url: avatarUrl,
        auth_provider: 'google',
        phone_encrypted: null,
        address_encrypted: null,
        role: 'customer',
        created_at: now,
        updated_at: now,
      });
      userObj = {
        id: result.insertedId.toHexString(),
        name,
        email,
        role: 'customer',
        avatarUrl,
        authProvider: 'google',
        phone: null,
        address: null,
      };
      sendWelcomeEmail({ to: email, name });
    }

    const token = signToken(userObj);
    return res.json({ token, user: userObj });
  } catch (err) {
    if (err.message?.includes('Token') || err.message?.includes('audience') || err.message?.includes('Wrong')) {
      return res.status(401).json({ error: 'Invalid or expired Google Sign-In token' });
    }
    return next(err);
  }
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const userObjId = toObjectId(req.user.id);
    if (!userObjId) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const { users } = await getCollections();
    const u = await users.findOne({ _id: userObjId });
    if (!u) {
      return res.status(404).json({ error: 'User not found' });
    }

    return res.json({
      ...formatAuthUser(u),
      createdAt: u.created_at,
    });
  } catch (err) {
    return next(err);
  }
});

router.put('/me', requireAuth, validate(updateProfileSchema), async (req, res, next) => {
  try {
    const userObjId = toObjectId(req.user.id);
    if (!userObjId) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const { name, phone, address } = req.body;
    const cleanPhone = phone ? phone.trim() : null;
    const cleanAddress = address ? address.trim() : null;

    const { users } = await getCollections();
    const updated = await users.findOneAndUpdate(
      { _id: userObjId },
      {
        $set: {
          name,
          phone_encrypted: encrypt(cleanPhone),
          address_encrypted: encrypt(cleanAddress),
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return res.status(404).json({ error: 'User not found' });
    }

    return res.json({
      user: formatAuthUser(updated),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/me/avatar', requireAuth, runAvatarMulter, async (req, res, next) => {
  try {
    const userObjId = toObjectId(req.user.id);
    if (!userObjId) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No image file uploaded (field name: file)' });
    }

    const { users } = await getCollections();
    const existing = await users.findOne({ _id: userObjId });
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const uploaded = await uploadImageBuffer(req.file.buffer, {
      folder: 'adivena/avatars',
      filename: req.file.originalname,
    });

    if (existing.avatar_public_id) {
      await deleteMediaAsset(existing.avatar_public_id).catch(() => {});
    }

    const updated = await users.findOneAndUpdate(
      { _id: userObjId },
      {
        $set: {
          avatar_url: uploaded.url,
          avatar_public_id: uploaded.publicId,
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );

    return res.json({ user: formatAuthUser(updated) });
  } catch (err) {
    return next(err);
  }
});

router.delete('/me/avatar', requireAuth, async (req, res, next) => {
  try {
    const userObjId = toObjectId(req.user.id);
    if (!userObjId) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const { users } = await getCollections();
    const existing = await users.findOne({ _id: userObjId });
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (existing.avatar_public_id) {
      await deleteMediaAsset(existing.avatar_public_id).catch(() => {});
    }

    const updated = await users.findOneAndUpdate(
      { _id: userObjId },
      {
        $set: {
          avatar_url: null,
          avatar_public_id: null,
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );

    return res.json({ user: formatAuthUser(updated) });
  } catch (err) {
    return next(err);
  }
});

const syncCartSchema = z.object({
  cart: z
    .array(
      z.object({
        productId: z.string().trim().regex(/^[0-9a-fA-F]{24}$/),
        qty: z.coerce.number().int().min(1).max(20),
      })
    )
    .max(50)
    .default([]),
});

const syncWishlistSchema = z.object({
  wishlist: z.array(z.string().trim().regex(/^[0-9a-fA-F]{24}$/)).max(100).default([]),
});

const syncStateSchema = z.object({
  cart: syncCartSchema.shape.cart.optional().default([]),
  wishlist: syncWishlistSchema.shape.wishlist.optional().default([]),
});

async function hydrateCart(cartEntries, productsCol) {
  if (!Array.isArray(cartEntries) || cartEntries.length === 0) return [];
  const objIds = cartEntries.map((c) => toObjectId(c.productId)).filter(Boolean);
  if (objIds.length === 0) return [];
  const docs = await productsCol.find({ _id: { $in: objIds } }).toArray();
  const docMap = new Map(docs.map((d) => [d._id.toHexString(), d]));

  const hydrated = [];
  for (const item of cartEntries) {
    const p = docMap.get(item.productId);
    if (!p || Number(p.stock) <= 0) continue;
    const stored = Array.isArray(p.images) ? p.images : [];
    const images = stored.length > 0 ? stored : p.image_url ? [p.image_url] : [];
    const price = Number(p.price);
    const mrp = Number(p.mrp);
    const pct = mrp > price ? Math.round(((mrp - price) / mrp) * 100) : 0;
    hydrated.push({
      id: p._id.toHexString(),
      sku: p.sku,
      name: p.name,
      category: p.category_slug,
      categorySlug: p.category_slug,
      ageGroup: p.age_group,
      price,
      mrp,
      discount: pct > 0 ? `${pct}% off` : '',
      stock: Number(p.stock),
      tint: p.tint || 'bg-oat',
      imageUrl: p.image_url || images[0] || null,
      images,
      qty: Math.min(Number(item.qty || 1), Number(p.stock), 20),
    });
  }
  return hydrated;
}

router.post('/me/sync', requireAuth, validate(syncStateSchema), async (req, res, next) => {
  try {
    const userObjId = toObjectId(req.user.id);
    if (!userObjId) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const { users, products } = await getCollections();
    const u = await users.findOne({ _id: userObjId }, { projection: { cart: 1, wishlist: 1 } });
    if (!u) {
      return res.status(404).json({ error: 'User not found' });
    }

    const mergedCartMap = new Map();
    for (const item of Array.isArray(u.cart) ? u.cart : []) {
      if (item?.productId) mergedCartMap.set(item.productId, Number(item.qty || 1));
    }
    for (const item of req.body.cart || []) {
      const prev = mergedCartMap.get(item.productId) || 0;
      mergedCartMap.set(item.productId, Math.min(20, Math.max(prev, Number(item.qty || 1))));
    }

    const cleanCartEntries = Array.from(mergedCartMap.entries())
      .slice(0, 50)
      .map(([productId, qty]) => ({ productId, qty }));
    const mergedWishlist = Array.from(
      new Set([...(Array.isArray(u.wishlist) ? u.wishlist : []), ...(req.body.wishlist || [])])
    ).slice(0, 100);

    await users.updateOne(
      { _id: userObjId },
      { $set: { cart: cleanCartEntries, wishlist: mergedWishlist, updated_at: new Date() } }
    );

    const hydratedCart = await hydrateCart(cleanCartEntries, products);
    return res.json({ cart: hydratedCart, wishlist: mergedWishlist });
  } catch (err) {
    return next(err);
  }
});

router.put('/me/cart', requireAuth, validate(syncCartSchema), async (req, res, next) => {
  try {
    const userObjId = toObjectId(req.user.id);
    if (!userObjId) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    const { users } = await getCollections();
    await users.updateOne(
      { _id: userObjId },
      { $set: { cart: req.body.cart, updated_at: new Date() } }
    );
    return res.json({ cart: req.body.cart });
  } catch (err) {
    return next(err);
  }
});

router.put('/me/wishlist', requireAuth, validate(syncWishlistSchema), async (req, res, next) => {
  try {
    const userObjId = toObjectId(req.user.id);
    if (!userObjId) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    const { users } = await getCollections();
    await users.updateOne(
      { _id: userObjId },
      { $set: { wishlist: req.body.wishlist, updated_at: new Date() } }
    );
    return res.json({ wishlist: req.body.wishlist });
  } catch (err) {
    return next(err);
  }
});

export default router;
