import { v2 as cloudinary } from 'cloudinary';

function getProviderConfig() {
  const provider = (process.env.MEDIA_STORAGE_PROVIDER || 'cloudinary').toLowerCase();
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();
  return { provider, cloudName, apiKey, apiSecret };
}

export function isMediaConfigured() {
  const { provider, cloudName, apiKey, apiSecret } = getProviderConfig();
  return provider === 'cloudinary' && Boolean(cloudName && apiKey && apiSecret);
}

function configureCloudinary() {
  const { cloudName, apiKey, apiSecret } = getProviderConfig();
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });
}

/**
 * Uploads an image buffer to Cloudinary and returns its secure URL and public_id.
 */
export function uploadImageBuffer(buffer, { folder = 'adivelle/products', filename } = {}) {
  if (!isMediaConfigured()) {
    const err = new Error(
      'Cloudinary media storage is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in adivelle-be/.env.'
    );
    err.statusCode = 503;
    throw err;
  }

  configureCloudinary();

  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: 'image',
        use_filename: Boolean(filename),
        unique_filename: true,
        transformation: [{ quality: 'auto', fetch_format: 'auto' }],
      },
      (error, result) => {
        if (error) return reject(error);
        return resolve({
          provider: 'cloudinary',
          publicId: result.public_id,
          url: result.secure_url,
          width: result.width,
          height: result.height,
        });
      }
    );

    uploadStream.end(buffer);
  });
}

/**
 * Deletes an image asset from Cloudinary by its public_id.
 */
export async function deleteMediaAsset(publicId) {
  if (!isMediaConfigured() || !publicId) return false;
  configureCloudinary();
  const res = await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
  return res.result === 'ok' || res.result === 'not found';
}
