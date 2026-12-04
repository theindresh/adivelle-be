import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  isEmailConfigured,
  sendEmail,
  sendWelcomeEmail,
  sendOrderConfirmationEmail,
  sendOrderStatusEmail,
  sendContactConfirmationEmail,
  sendNewsletterWelcomeEmail,
} from '../src/services/emailService.js';
import {
  isMediaConfigured,
  uploadImageBuffer,
  deleteMediaAsset,
} from '../src/services/mediaStorage.js';

describe('Adivena Backend Services — Configuration Guards & Edge Cases', () => {
  it('detects placeholder/missing SendGrid key and skips sending without throwing', async () => {
    const prevKey = process.env.SENDGRID_API_KEY;
    try {
      process.env.SENDGRID_API_KEY = 'SG.your-sendgrid-api-key';
      assert.equal(isEmailConfigured(), false);

      process.env.SENDGRID_API_KEY = '';
      assert.equal(isEmailConfigured(), false);

      process.env.SENDGRID_API_KEY = 'invalid-prefix-key';
      assert.equal(isEmailConfigured(), false);

      const res = await sendEmail({
        to: 'parent@example.com',
        subject: 'Test Subject',
        html: '<p>Hello</p>',
      });
      assert.deepEqual(res, { sent: false, reason: 'not_configured' });

      const welcome = await sendWelcomeEmail({ to: 'parent@example.com', name: 'Asha <script>' });
      assert.deepEqual(welcome, { sent: false, reason: 'not_configured' });

      const order = await sendOrderConfirmationEmail({
        to: 'parent@example.com',
        name: 'Asha',
        orderNumber: 'ORD-1001',
        total: 1299,
        items: [{ name: 'Organic Romper', quantity: 2, unitPrice: 649 }],
      });
      assert.deepEqual(order, { sent: false, reason: 'not_configured' });

      const status = await sendOrderStatusEmail({
        to: 'parent@example.com',
        name: 'Asha',
        orderNumber: 'ORD-1001',
        status: 'Shipped',
      });
      assert.deepEqual(status, { sent: false, reason: 'not_configured' });

      const contact = await sendContactConfirmationEmail({
        to: 'parent@example.com',
        name: 'Asha',
        subject: 'Sizing',
      });
      assert.deepEqual(contact, { sent: false, reason: 'not_configured' });

      const newsletter = await sendNewsletterWelcomeEmail({ to: 'parent@example.com' });
      assert.deepEqual(newsletter, { sent: false, reason: 'not_configured' });
    } finally {
      if (prevKey === undefined) delete process.env.SENDGRID_API_KEY;
      else process.env.SENDGRID_API_KEY = prevKey;
    }
  });

  it('recognizes a non-placeholder SG.* key in isEmailConfigured()', () => {
    const prevKey = process.env.SENDGRID_API_KEY;
    try {
      process.env.SENDGRID_API_KEY = 'SG.dummy_test_key_format_check';
      assert.equal(isEmailConfigured(), true);
    } finally {
      if (prevKey === undefined) delete process.env.SENDGRID_API_KEY;
      else process.env.SENDGRID_API_KEY = prevKey;
    }
  });

  it('guards media storage uploads and deletes when Cloudinary credentials are absent', async () => {
    const prevProvider = process.env.MEDIA_STORAGE_PROVIDER;
    const prevCloud = process.env.CLOUDINARY_CLOUD_NAME;
    const prevKey = process.env.CLOUDINARY_API_KEY;
    const prevSecret = process.env.CLOUDINARY_API_SECRET;
    try {
      process.env.MEDIA_STORAGE_PROVIDER = 'cloudinary';
      process.env.CLOUDINARY_CLOUD_NAME = '';
      process.env.CLOUDINARY_API_KEY = '';
      process.env.CLOUDINARY_API_SECRET = '';
      assert.equal(isMediaConfigured(), false);

      assert.throws(
        () => uploadImageBuffer(Buffer.from('fake-img'), { filename: 'test.png' }),
        (err) => err.statusCode === 503 && /not configured/i.test(err.message)
      );

      assert.equal(await deleteMediaAsset('adivena/products/sample'), false);

      process.env.CLOUDINARY_CLOUD_NAME = 'demo';
      process.env.CLOUDINARY_API_KEY = 'key';
      process.env.CLOUDINARY_API_SECRET = 'secret';
      assert.equal(isMediaConfigured(), true);
      assert.equal(await deleteMediaAsset(''), false);

      process.env.MEDIA_STORAGE_PROVIDER = 's3';
      assert.equal(isMediaConfigured(), false);
    } finally {
      if (prevProvider === undefined) delete process.env.MEDIA_STORAGE_PROVIDER;
      else process.env.MEDIA_STORAGE_PROVIDER = prevProvider;
      if (prevCloud === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
      else process.env.CLOUDINARY_CLOUD_NAME = prevCloud;
      if (prevKey === undefined) delete process.env.CLOUDINARY_API_KEY;
      else process.env.CLOUDINARY_API_KEY = prevKey;
      if (prevSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
      else process.env.CLOUDINARY_API_SECRET = prevSecret;
    }
  });
});
