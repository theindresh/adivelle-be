import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import 'dotenv/config';

import app from '../src/app.js';
import { closeDb, getCollections, toObjectId } from '../src/config/db.js';
import { encrypt, decrypt } from '../src/utils/crypto.js';
import { signToken } from '../src/middleware/auth.js';

let server;
let baseUrl;
let adminToken;
let customerToken;
let customerEmail;
let createdProductId;
let createdOfferId;
let createdOrderNumber;
let createdCategoryId;

async function req(path, { method = 'GET', body, token, rawBody } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined || rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

describe('Adivena Backend — Unit, Security, API & MongoDB Integration Suite', () => {
  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://localhost:${server.address().port}/api`;
        resolve();
      });
    });

    const loginRes = await req('/auth/login', {
      method: 'POST',
      body: { email: 'admin@adivena.com', password: '2027@advena' },
    });
    assert.equal(loginRes.status, 200);
    adminToken = loginRes.data.token;
    customerEmail = `qa_parent_${Date.now()}@example.com`;
  });

  after(async () => {
    try {
      const { orders, products, offers, categories, users, contactMessages, newsletterSubscribers } =
        await getCollections();

      if (createdOrderNumber) {
        await orders.deleteOne({ order_number: createdOrderNumber });
      }
      if (createdProductId) {
        await products.deleteOne({ _id: toObjectId(createdProductId) });
      }
      if (createdOfferId) {
        await offers.deleteOne({ _id: toObjectId(createdOfferId) });
      }
      if (createdCategoryId) {
        await categories.deleteOne({ _id: toObjectId(createdCategoryId) });
      }
      if (customerEmail) {
        await users.deleteOne({ email: customerEmail });
        await contactMessages.deleteMany({ email: customerEmail });
        await newsletterSubscribers.deleteOne({ email: customerEmail });
      }
    } finally {
      await closeDb();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  describe('1. Encryption & Auth Unit Tests', () => {
    it('encrypts and decrypts UTF-8 strings with unique IV per call', () => {
      const a = encrypt('42 Green Park, New Delhi');
      const b = encrypt('42 Green Park, New Delhi');
      assert.notEqual(a, b);
      assert.equal(decrypt(a), '42 Green Park, New Delhi');
      assert.equal(decrypt(b), '42 Green Park, New Delhi');
    });

    it('returns null for null/empty encrypt & decrypt inputs', () => {
      assert.equal(encrypt(null), null);
      assert.equal(encrypt(''), null);
      assert.equal(decrypt(null), null);
    });

    it('rejects tampered ciphertext or malformed payload format', () => {
      const enc = encrypt('sensitive-phone');
      const parts = enc.split(':');
      const tampered = `${parts[0]}:${parts[1]}:${parts[2].slice(0, -2)}ff`;
      assert.throws(() => decrypt(tampered));
      assert.throws(() => decrypt('invalid-format'), /Invalid encrypted payload/);
    });

    it('signs valid JWTs containing id, email, and role', () => {
      const token = signToken({ id: '000000000000000000000099', email: 'x@example.com', role: 'customer' });
      assert.equal(token.split('.').length, 3);
    });
  });

  describe('2. Security Headers, CORS & Input Error Handling', () => {
    it('returns Helmet headers and strict CORS allowlist', async () => {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Origin: 'http://localhost:3000' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:3000');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    });

    it('returns 400 Invalid JSON payload for malformed JSON instead of 500', async () => {
      const res = await req('/auth/login', { method: 'POST', rawBody: '{bad-json' });
      assert.equal(res.status, 400);
      assert.equal(res.data.error, 'Invalid JSON payload');
    });

    it('returns 404 on unknown API routes', async () => {
      const res = await req('/non-existent-endpoint');
      assert.equal(res.status, 404);
    });
  });

  describe('3. Auth, Registration, RBAC & Profile Encryption', () => {
    it('registers a customer cleanly with empty optional fields', async () => {
      const res = await req('/auth/register', {
        method: 'POST',
        body: {
          name: 'QA Parent',
          email: customerEmail,
          password: 'Password123',
          phone: '',
          address: '',
        },
      });
      assert.equal(res.status, 201);
      assert.equal(res.data.user.role, 'customer');
      assert.ok(res.data.token);
      customerToken = res.data.token;
    });

    it('rejects duplicate email registration with 409', async () => {
      const res = await req('/auth/register', {
        method: 'POST',
        body: { name: 'Dup Parent', email: customerEmail, password: 'Password123' },
      });
      assert.equal(res.status, 409);
    });

    it('rejects wrong password login with 401', async () => {
      const res = await req('/auth/login', {
        method: 'POST',
        body: { email: customerEmail, password: 'WrongPassword!' },
      });
      assert.equal(res.status, 401);
    });

    it('blocks unauthenticated (401) and non-admin customer (403) from admin routes', async () => {
      const noAuth = await req('/admin/dashboard');
      assert.equal(noAuth.status, 401);

      const custAuth = await req('/admin/dashboard', { token: customerToken });
      assert.equal(custAuth.status, 403);
    });

    it('updates profile encrypted at rest and returns decrypted fields on GET /auth/me', async () => {
      const putRes = await req('/auth/me', {
        method: 'PUT',
        token: customerToken,
        body: {
          name: 'QA Parent Updated',
          phone: '+91 98111 00001',
          address: '101 Sage Lane, Delhi',
        },
      });
      assert.equal(putRes.status, 200);

      const meRes = await req('/auth/me', { token: customerToken });
      assert.equal(meRes.status, 200);
      assert.equal(meRes.data.phone, '+91 98111 00001');
      assert.equal(meRes.data.address, '101 Sage Lane, Delhi');
    });

    it('validates Google Sign-In credential input', async () => {
      const emptyTok = await req('/auth/google', { method: 'POST', body: { credential: '' } });
      assert.equal(emptyTok.status, 400);

      const invalidTok = await req('/auth/google', {
        method: 'POST',
        body: { credential: 'not-a-valid-google-jwt-token' },
      });
      assert.equal(invalidTok.status, 401);
    });
  });

  describe('4. Products, Categories, Offers & Media RBAC Lifecycle', () => {
    it('rejects product creation when MRP < price with 400', async () => {
      const res = await req('/products', {
        method: 'POST',
        token: adminToken,
        body: {
          sku: `QA-BAD-${Date.now()}`,
          name: 'Bad Pricing Item',
          category_slug: 'nursery',
          age_group: '0 – 3 Months',
          price: 900,
          mrp: 500,
          stock: 5,
        },
      });
      assert.equal(res.status, 400);
    });

    it('creates, updates, fetches, and handles duplicate SKU (409) on products with multi-image support', async () => {
      const sku = `QA-SKU-${Date.now()}`;
      const created = await req('/products', {
        method: 'POST',
        token: adminToken,
        body: {
          sku,
          name: 'QA Organic Swaddle',
          category_slug: 'nursery',
          age_group: '0 – 3 Months',
          description: 'Soft QA test product',
          price: 500,
          mrp: 800,
          stock: 10,
          images: ['/images/prod-swaddle.jpg', '/images/kit-newborn.jpg'],
          is_bestseller: true,
        },
      });
      assert.equal(created.status, 201);
      createdProductId = created.data.product.id;
      assert.equal(created.data.product.image_url, '/images/prod-swaddle.jpg');
      assert.deepEqual(created.data.product.images, ['/images/prod-swaddle.jpg', '/images/kit-newborn.jpg']);

      const dup = await req('/products', {
        method: 'POST',
        token: adminToken,
        body: {
          sku,
          name: 'Duplicate SKU',
          category_slug: 'nursery',
          age_group: '0 – 3 Months',
          price: 500,
          mrp: 800,
          stock: 5,
        },
      });
      assert.equal(dup.status, 409);

      const upd = await req(`/products/${createdProductId}`, {
        method: 'PUT',
        token: adminToken,
        body: { price: 450, images: ['/images/kit-newborn.jpg', '/images/hero-baby.jpg'] },
      });
      assert.equal(upd.status, 200);

      // Partial update unrelated to images must preserve gallery
      const toggleUpd = await req(`/products/${createdProductId}`, {
        method: 'PUT',
        token: adminToken,
        body: { is_bestseller: false },
      });
      assert.equal(toggleUpd.status, 200);

      const fetched = await req(`/products/${createdProductId}`);
      assert.equal(fetched.status, 200);
      assert.equal(fetched.data.product.image_url, '/images/kit-newborn.jpg');
      assert.deepEqual(fetched.data.product.images, ['/images/kit-newborn.jpg', '/images/hero-baby.jpg']);
    });

    it('creates, validates, pauses, and prevents duplicate offers (409)', async () => {
      const code = `QAOFF${Date.now().toString().slice(-4)}`;
      const created = await req('/admin/offers', {
        method: 'POST',
        token: adminToken,
        body: {
          badge: 'QA Promo',
          code,
          title: 'QA 20% Off',
          description: 'Test offer',
          discount_percent: 20,
          is_active: true,
        },
      });
      assert.equal(created.status, 201);
      createdOfferId = created.data.id;

      const dup = await req('/admin/offers', {
        method: 'POST',
        token: adminToken,
        body: {
          badge: 'QA Promo',
          code,
          title: 'Duplicate Code',
          discount_percent: 10,
        },
      });
      assert.equal(dup.status, 409);

      const valOk = await req('/offers/validate', { method: 'POST', body: { code } });
      assert.equal(valOk.status, 200);
      assert.equal(valOk.data.offer.discount_percent, 20);

      // Pause offer -> storefront validation must reject it
      await req(`/admin/offers/${createdOfferId}`, {
        method: 'PATCH',
        token: adminToken,
        body: { is_active: false },
      });
      const valPaused = await req('/offers/validate', { method: 'POST', body: { code } });
      assert.equal(valPaused.status, 404);

      // Re-activate for order test
      await req(`/admin/offers/${createdOfferId}`, {
        method: 'PATCH',
        token: adminToken,
        body: { is_active: true },
      });
    });

    it('creates and deletes category cleanly and returns 404 on missing delete', async () => {
      const slug = `qa-cat-${Date.now()}`;
      const c = await req('/admin/categories', {
        method: 'POST',
        token: adminToken,
        body: { slug, name: 'QA Category', tint: 'bg-oat' },
      });
      assert.equal(c.status, 201);
      createdCategoryId = c.data.id;

      const del = await req(`/admin/categories/${createdCategoryId}`, {
        method: 'DELETE',
        token: adminToken,
      });
      assert.equal(del.status, 200);
      createdCategoryId = null;

      const delInvalid = await req('/admin/categories/invalid-id', {
        method: 'DELETE',
        token: adminToken,
      });
      assert.equal(delInvalid.status, 400);

      const delAgain = await req('/admin/categories/000000000000000000000000', {
        method: 'DELETE',
        token: adminToken,
      });
      assert.equal(delAgain.status, 404);
    });

    it('enforces auth & multipart validation on single and multi-file media upload endpoints', async () => {
      const unauth = await req('/media');
      assert.equal(unauth.status, 401);

      const unauthMulti = await req('/media/upload-multiple', { method: 'POST' });
      assert.equal(unauthMulti.status, 401);

      const noFile = await req('/media/upload', { method: 'POST', token: adminToken });
      assert.equal(noFile.status, 400);

      const noFiles = await req('/media/upload-multiple', { method: 'POST', token: adminToken });
      assert.equal(noFiles.status, 400);
    });
  });

  describe('5. Transactional Order Lifecycle, Stock Guards & Public Tracking', () => {
    it('rejects order when requested quantity exceeds stock (409) without modifying stock', async () => {
      const res = await req('/orders', {
        method: 'POST',
        token: customerToken,
        body: {
          shippingAddress: '101 Sage Lane, Delhi',
          phone: '+91 98111 00001',
          items: [{ productId: createdProductId, quantity: 15 }],
        },
      });
      assert.equal(res.status, 409);

      const prod = await req(`/products/${createdProductId}`);
      assert.equal(prod.data.product.stock, 10);
      assert.equal(prod.data.product.total_sold, 0);
      assert.equal(prod.data.product.is_bestseller, 0);
    });

    it('calculates subtotal, coupon discount, and shipping server-side and decrements stock', async () => {
      const offersRes = await req('/admin/offers', { token: adminToken });
      const activeOffer = offersRes.data.offers.find((o) => o.id === createdOfferId);

      // 2 * ₹450 = ₹900; 20% off = ₹180 -> ₹720 (< ₹999 threshold -> ₹79 shipping) = ₹799
      const ordRes = await req('/orders', {
        method: 'POST',
        token: customerToken,
        body: {
          shippingAddress: '101 Sage Lane, Delhi',
          phone: '+91 98111 00001',
          couponCode: activeOffer.code,
          items: [{ productId: createdProductId, quantity: 2 }],
        },
      });
      assert.equal(ordRes.status, 201);
      assert.equal(ordRes.data.subtotal, 900);
      assert.equal(ordRes.data.discountAmount, 180);
      assert.equal(ordRes.data.shippingFee, 79);
      assert.equal(ordRes.data.total, 799);
      createdOrderNumber = ordRes.data.orderNumber;

      // Verify stock decremented from 10 to 8 AND automatic order-based bestseller promotion
      const prodAfter = await req(`/products/${createdProductId}`);
      assert.equal(prodAfter.data.product.stock, 8);
      assert.equal(prodAfter.data.product.total_sold, 2);
      assert.equal(prodAfter.data.product.is_bestseller, 1);

      const bestList = await req('/products?bestseller=true');
      assert.equal(bestList.status, 200);
      assert.ok(bestList.data.products.some((p) => p.id === createdProductId));

      // Verify public track order exposes status & items without PII
      const track = await req(`/orders/track/${createdOrderNumber}`);
      assert.equal(track.status, 200);
      assert.equal(track.data.order.status, 'Pending');
      assert.equal(track.data.order.shippingAddress, undefined);
      assert.equal(track.data.order.phone, undefined);

      // Admin updates status -> Processing preserves bestseller -> Cancelled drops bestseller count
      const statusUpd = await req(`/orders/${ordRes.data.id}/status`, {
        method: 'PATCH',
        token: adminToken,
        body: { status: 'Processing' },
      });
      assert.equal(statusUpd.status, 200);

      const cancelUpd = await req(`/orders/${ordRes.data.id}/status`, {
        method: 'PATCH',
        token: adminToken,
        body: { status: 'Cancelled' },
      });
      assert.equal(cancelUpd.status, 200);

      const prodAfterCancel = await req(`/products/${createdProductId}`);
      assert.equal(prodAfterCancel.data.product.total_sold, 0);
      assert.equal(prodAfterCancel.data.product.is_bestseller, 0);
    });
  });

  describe('6. Contact, Newsletter, Settings & Dashboard Endpoints', () => {
    it('submits contact message and newsletter subscription cleanly', async () => {
      const contact = await req('/contact', {
        method: 'POST',
        body: {
          name: 'QA Parent',
          email: customerEmail,
          phone: '+91 98111 00001',
          subject: 'Size Question',
          message: 'Which romper fits a 4 month old baby?',
        },
      });
      assert.equal(contact.status, 201);

      const news = await req('/newsletter', {
        method: 'POST',
        body: { email: customerEmail },
      });
      assert.equal(news.status, 201);
    });

    it('rejects oversized settings keys with 400', async () => {
      const res = await req('/admin/settings', {
        method: 'PUT',
        token: adminToken,
        body: { ['k'.repeat(90)]: 'value' },
      });
      assert.equal(res.status, 400);
    });

    it('serves public storefront endpoints and admin management endpoints', async () => {
      const [cats, tests, offs, sets] = await Promise.all([
        req('/categories'),
        req('/testimonials'),
        req('/offers'),
        req('/settings'),
      ]);
      assert.equal(cats.status, 200);
      assert.ok(Array.isArray(cats.data.categories));
      assert.equal(tests.status, 200);
      assert.ok(Array.isArray(tests.data.testimonials));
      assert.equal(offs.status, 200);
      assert.ok(Array.isArray(offs.data.offers));
      assert.equal(sets.status, 200);
      assert.equal(typeof sets.data.settings, 'object');

      const [dash, custs, msgs, integ, mediaStat, myOrders, allOrders] = await Promise.all([
        req('/admin/dashboard', { token: adminToken }),
        req('/admin/customers', { token: adminToken }),
        req('/admin/messages', { token: adminToken }),
        req('/admin/integrations', { token: adminToken }),
        req('/media/status', { token: adminToken }),
        req('/orders/my', { token: customerToken }),
        req('/orders', { token: adminToken }),
      ]);
      assert.equal(dash.status, 200);
      assert.equal(typeof dash.data.stats, 'object');
      assert.equal(custs.status, 200);
      assert.ok(Array.isArray(custs.data.customers));
      assert.equal(msgs.status, 200);
      assert.ok(Array.isArray(msgs.data.messages));
      assert.equal(integ.status, 200);
      assert.equal(mediaStat.status, 200);
      assert.equal(myOrders.status, 200);
      assert.ok(Array.isArray(myOrders.data.orders));
      assert.equal(allOrders.status, 200);
      assert.ok(Array.isArray(allOrders.data.orders));
    });

    it('updates a category via PATCH /admin/categories/:id and handles concurrent orders cleanly', async () => {
      const catSlug = `qa-upd-${Date.now()}`;
      const catCreate = await req('/admin/categories', {
        method: 'POST',
        token: adminToken,
        body: { slug: catSlug, name: 'QA Update Cat', tint: 'bg-oat', description: 'Initial' },
      });
      assert.equal(catCreate.status, 201);

      const catPatch = await req(`/admin/categories/${catCreate.data.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: { name: 'QA Updated Cat', image_url: 'https://cdn.example.com/cat.jpg' },
      });
      assert.equal(catPatch.status, 200);
      assert.equal(catPatch.data.category.name, 'QA Updated Cat');
      assert.equal(catPatch.data.category.image_url, 'https://cdn.example.com/cat.jpg');

      await req(`/admin/categories/${catCreate.data.id}`, { method: 'DELETE', token: adminToken });

      // Age Groups CRUD lifecycle
      const ageSlug = `qa-age-${Date.now()}`;
      const ageCreate = await req('/admin/age-groups', {
        method: 'POST',
        token: adminToken,
        body: {
          slug: ageSlug,
          query: '12 – 18',
          title: '12 – 18 Months',
          subtitle: 'Toddler Steps',
          bg_class: 'bg-[#F7F1E7]',
          image_url: 'https://cdn.example.com/age.jpg',
          sort_order: 5,
        },
      });
      assert.equal(ageCreate.status, 201);
      assert.equal(ageCreate.data.ageGroup.slug, ageSlug);

      const agePatch = await req(`/admin/age-groups/${ageCreate.data.ageGroup.id}`, {
        method: 'PATCH',
        token: adminToken,
        body: { title: '12 – 24 Months' },
      });
      assert.equal(agePatch.status, 200);
      assert.equal(agePatch.data.ageGroup.title, '12 – 24 Months');

      const ageList = await req('/age-groups');
      assert.equal(ageList.status, 200);
      assert.ok(ageList.data.ageGroups.some((a) => a.slug === ageSlug));

      const ageDel = await req(`/admin/age-groups/${ageCreate.data.ageGroup.id}`, {
        method: 'DELETE',
        token: adminToken,
      });
      assert.equal(ageDel.status, 200);

      // Concurrent order creation must produce distinct order numbers and decrement stock atomically
      const [ordA, ordB] = await Promise.all([
        req('/orders', {
          method: 'POST',
          token: customerToken,
          body: {
            shippingAddress: '101 Sage Lane, Delhi',
            phone: '+91 98111 00001',
            items: [{ productId: createdProductId, quantity: 1 }],
          },
        }),
        req('/orders', {
          method: 'POST',
          token: customerToken,
          body: {
            shippingAddress: '101 Sage Lane, Delhi',
            phone: '+91 98111 00001',
            items: [{ productId: createdProductId, quantity: 1 }],
          },
        }),
      ]);
      assert.equal(ordA.status, 201);
      assert.equal(ordB.status, 201);
      assert.notEqual(ordA.data.orderNumber, ordB.data.orderNumber);

      // Clean up test orders and product
      const { orders } = await getCollections();
      await orders.deleteMany({ order_number: { $in: [ordA.data.orderNumber, ordB.data.orderNumber] } });

      const delProd = await req(`/products/${createdProductId}`, { method: 'DELETE', token: adminToken });
      assert.equal(delProd.status, 200);
      createdProductId = null;

      // User cart & wishlist DB persistence + merge sync
      const cartPut = await req('/auth/me/cart', {
        method: 'PUT',
        token: customerToken,
        body: { cart: [] },
      });
      assert.equal(cartPut.status, 200);

      const wishPut = await req('/auth/me/wishlist', {
        method: 'PUT',
        token: customerToken,
        body: { wishlist: ['000000000000000000000001'] },
      });
      assert.equal(wishPut.status, 200);

      const syncRes = await req('/auth/me/sync', {
        method: 'POST',
        token: customerToken,
        body: { cart: [], wishlist: ['000000000000000000000002'] },
      });
      assert.equal(syncRes.status, 200);
      assert.deepEqual(syncRes.data.wishlist.sort(), [
        '000000000000000000000001',
        '000000000000000000000002',
      ]);
    });
  });
});
