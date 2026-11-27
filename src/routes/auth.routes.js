import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import pool from '../config/db.js';
import { encrypt, decrypt } from '../utils/crypto.js';
import { signToken, requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { sendWelcomeEmail } from '../services/emailService.js';

const router = Router();
const googleClient = new OAuth2Client();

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

router.post('/register', validate(registerSchema), async (req, res, next) => {
  try {
    const { name, email, password, phone, address } = req.body;

    const [existing] = await pool.execute('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const cleanPhone = phone ? phone.trim() : null;
    const cleanAddress = address ? address.trim() : null;

    const [result] = await pool.execute(
      `INSERT INTO users (name, email, password_hash, auth_provider, phone_encrypted, address_encrypted, role)
       VALUES (?, ?, ?, 'local', ?, ?, 'customer')`,
      [name, email, passwordHash, encrypt(cleanPhone), encrypt(cleanAddress)]
    );

    const user = { id: result.insertId, name, email, role: 'customer', authProvider: 'local', avatarUrl: null };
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
    return next(err);
  }
});

router.post('/login', validate(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body;

    const [rows] = await pool.execute(
      'SELECT id, name, email, password_hash, avatar_url, auth_provider, phone_encrypted, address_encrypted, role FROM users WHERE email = ?',
      [email]
    );

    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const userRow = rows[0];
    if (!userRow.password_hash) {
      return res.status(400).json({
        error: 'This account uses Google Sign-In. Please continue with Google.',
      });
    }

    const valid = await bcrypt.compare(password, userRow.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = signToken(userRow);
    return res.json({
      token,
      user: {
        id: userRow.id,
        name: userRow.name,
        email: userRow.email,
        role: userRow.role,
        avatarUrl: userRow.avatar_url,
        authProvider: userRow.auth_provider,
        phone: decrypt(userRow.phone_encrypted),
        address: decrypt(userRow.address_encrypted),
      },
    });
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

    const [rows] = await pool.execute(
      'SELECT id, name, email, google_id, avatar_url, auth_provider, phone_encrypted, address_encrypted, role FROM users WHERE google_id = ? OR email = ? LIMIT 1',
      [googleId, email]
    );

    let userObj;
    if (rows.length > 0) {
      const existing = rows[0];
      if (!existing.google_id || existing.avatar_url !== avatarUrl) {
        await pool.execute(
          'UPDATE users SET google_id = ?, avatar_url = ? WHERE id = ?',
          [googleId, avatarUrl, existing.id]
        );
      }
      userObj = {
        id: existing.id,
        name: existing.name,
        email: existing.email,
        role: existing.role,
        avatarUrl: avatarUrl || existing.avatar_url,
        authProvider: existing.auth_provider,
        phone: decrypt(existing.phone_encrypted),
        address: decrypt(existing.address_encrypted),
      };
    } else {
      const [result] = await pool.execute(
        `INSERT INTO users (name, email, google_id, avatar_url, auth_provider, role)
         VALUES (?, ?, ?, ?, 'google', 'customer')`,
        [name, email, googleId, avatarUrl]
      );
      userObj = {
        id: result.insertId,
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
    const [rows] = await pool.execute(
      'SELECT id, name, email, avatar_url, auth_provider, phone_encrypted, address_encrypted, role, created_at FROM users WHERE id = ?',
      [req.user.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const u = rows[0];
    return res.json({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      avatarUrl: u.avatar_url,
      authProvider: u.auth_provider,
      phone: decrypt(u.phone_encrypted),
      address: decrypt(u.address_encrypted),
      createdAt: u.created_at,
    });
  } catch (err) {
    return next(err);
  }
});

router.put('/me', requireAuth, validate(updateProfileSchema), async (req, res, next) => {
  try {
    const { name, phone, address } = req.body;
    const cleanPhone = phone ? phone.trim() : null;
    const cleanAddress = address ? address.trim() : null;

    await pool.execute(
      'UPDATE users SET name = ?, phone_encrypted = ?, address_encrypted = ? WHERE id = ?',
      [name, encrypt(cleanPhone), encrypt(cleanAddress), req.user.id]
    );

    return res.json({
      user: {
        id: req.user.id,
        name,
        email: req.user.email,
        role: req.user.role,
        phone: cleanPhone,
        address: cleanAddress,
      },
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
