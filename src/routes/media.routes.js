import { Router } from 'express';
import multer from 'multer';
import { getCollections, serializeDoc, toObjectId } from '../config/db.js';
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
    const { mediaAssets } = await getCollections();
    const rows = await mediaAssets.find().sort({ _id: -1 }).toArray();
    return res.json({ assets: rows.map(serializeDoc) });
  } catch (err) {
    return next(err);
  }
});

function runMulter(multerMiddleware) {
  return (req, res, next) => {
    multerMiddleware(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          err.statusCode = 400;
          err.message = 'Each image must be 5MB or smaller';
        } else if (err.code === 'LIMIT_UNEXPECTED_FILE') {
          err.statusCode = 400;
          err.message = 'Maximum 10 images can be uploaded at once';
        }
        return next(err);
      }
      return next();
    });
  };
}

async function persistUploadedFile(file) {
  const uploaded = await uploadImageBuffer(file.buffer, {
    folder: 'adivena/products',
    filename: file.originalname,
  });

  const { mediaAssets } = await getCollections();
  const result = await mediaAssets.insertOne({
    provider: uploaded.provider,
    public_id: uploaded.publicId,
    url: uploaded.url,
    file_name: file.originalname,
    mime_type: file.mimetype,
    size_bytes: file.size,
    created_at: new Date(),
  });

  return {
    id: result.insertedId.toHexString(),
    provider: uploaded.provider,
    publicId: uploaded.publicId,
    url: uploaded.url,
    fileName: file.originalname,
    mimeType: file.mimetype,
    sizeBytes: file.size,
  };
}

router.post(
  '/upload',
  requireAuth,
  requireAdmin,
  runMulter(upload.single('file')),
  async (req, res, next) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No image file uploaded (field name: file)' });
      }
      const asset = await persistUploadedFile(req.file);
      return res.status(201).json({ asset });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/upload-multiple',
  requireAuth,
  requireAdmin,
  runMulter(upload.array('files', 10)),
  async (req, res, next) => {
    try {
      const files = req.files || [];
      if (files.length === 0) {
        return res.status(400).json({ error: 'No image files uploaded (field name: files)' });
      }
      const assets = await Promise.all(files.map((file) => persistUploadedFile(file)));
      return res.status(201).json({ assets });
    } catch (err) {
      return next(err);
    }
  }
);

router.put(
  '/:id/replace',
  requireAuth,
  requireAdmin,
  runMulter(upload.single('file')),
  async (req, res, next) => {
    try {
      const objId = toObjectId(req.params.id);
      if (!objId) {
        return res.status(400).json({ error: 'Invalid media asset ID' });
      }
      if (!req.file) {
        return res.status(400).json({ error: 'No image file uploaded (field name: file)' });
      }

      const { mediaAssets } = await getCollections();
      const existing = await mediaAssets.findOne({ _id: objId });
      if (!existing) {
        return res.status(404).json({ error: 'Media asset not found' });
      }

      const uploaded = await uploadImageBuffer(req.file.buffer, {
        folder: 'adivena/products',
        filename: req.file.originalname,
      });

      if (existing.public_id) {
        await deleteMediaAsset(existing.public_id).catch(() => {});
      }

      await mediaAssets.updateOne(
        { _id: objId },
        {
          $set: {
            provider: uploaded.provider,
            public_id: uploaded.publicId,
            url: uploaded.url,
            file_name: req.file.originalname,
            mime_type: req.file.mimetype,
            size_bytes: req.file.size,
            updated_at: new Date(),
          },
        }
      );

      return res.json({
        asset: {
          id: objId.toHexString(),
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
    const objId = toObjectId(req.params.id);
    if (!objId) {
      return res.status(400).json({ error: 'Invalid media asset ID' });
    }

    const { mediaAssets } = await getCollections();
    const existing = await mediaAssets.findOne({ _id: objId }, { projection: { public_id: 1 } });
    if (!existing) {
      return res.status(404).json({ error: 'Media asset not found' });
    }

    await deleteMediaAsset(existing.public_id).catch(() => {});
    await mediaAssets.deleteOne({ _id: objId });
    return res.json({ deleted: true, id: objId.toHexString() });
  } catch (err) {
    return next(err);
  }
});

export default router;
