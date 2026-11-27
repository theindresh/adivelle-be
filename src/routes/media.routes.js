import { Router } from 'express';
import multer from 'multer';
import pool from '../config/db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import {
  isMediaConfigured,
  uploadImageBuffer,
  deleteMediaAsset,
} from '../services/mediaStorage.js';

const router = Router();

const ALLOWED_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    if (ALLOWED_MIME.has(file.mimetype)) {
      return cb(null, true);
    }
    const err = new Error('Only JPEG, PNG, WebP, and GIF images are allowed');
    err.statusCode = 400;
    return cb(err);
  },
});

router.get('/status', requireAuth, requireAdmin, (_req, res) => {
  res.json({
    provider: (process.env.MEDIA_STORAGE_PROVIDER || 'cloudinary').toLowerCase(),
    configured: isMediaConfigured(),
  });
});

router.get('/', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, provider, public_id, url, file_name, mime_type, size_bytes, created_at FROM media_assets ORDER BY id DESC'
    );
    return res.json({ assets: rows });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/upload',
  requireAuth,
  requireAdmin,
  (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          err.statusCode = 400;
          err.message = 'Image must be 5MB or smaller';
        }
        return next(err);
      }
      return next();
    });
  },
  async (req, res, next) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No image file uploaded (field name: file)' });
      }

      const uploaded = await uploadImageBuffer(req.file.buffer, {
        folder: 'adivelle/products',
        filename: req.file.originalname,
      });

      const [result] = await pool.execute(
        `INSERT INTO media_assets (provider, public_id, url, file_name, mime_type, size_bytes)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          uploaded.provider,
          uploaded.publicId,
          uploaded.url,
          req.file.originalname,
          req.file.mimetype,
          req.file.size,
        ]
      );

      return res.status(201).json({
        asset: {
          id: result.insertId,
          provider: uploaded.provider,
          publicId: uploaded.publicId,
          url: uploaded.url,
          fileName: req.file.originalname,
          mimeType: req.file.mimetype,
          sizeBytes: req.file.size,
        },
      });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid media asset ID' });
    }
    const [rows] = await pool.execute('SELECT public_id FROM media_assets WHERE id = ?', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Media asset not found' });
    }

    await deleteMediaAsset(rows[0].public_id).catch(() => {});
    await pool.execute('DELETE FROM media_assets WHERE id = ?', [id]);
    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
});

export default router;
