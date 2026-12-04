import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { getCollections, toObjectId } from '../config/db.js';
import { encrypt, decrypt } from '../utils/crypto.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  sendOrderConfirmationEmail,
  sendOrderStatusEmail,
} from '../services/emailService.js';

const router = Router();

const createOrderSchema = z.object({
  shippingAddress: z.string().trim().min(8).max(500),
  phone: z.string().trim().min(7).max(20),
  couponCode: z.string().trim().max(40).toUpperCase().optional().or(z.literal('')),
  items: z
    .array(
      z.object({
        productId: z.string().trim().regex(/^[0-9a-fA-F]{24}$/, 'Invalid product ID'),
        quantity: z.coerce.number().int().min(1).max(20),
      })
    )
    .min(1)
    .max(50),
});

const statusSchema = z.object({
  status: z.enum(['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled']),
});

/**
 * Restores previously decremented product stock counts if order creation fails mid-flight.
 */
async function restoreStock(productsCol, decrementedItems) {
  for (const d of decrementedItems) {
    await productsCol.updateOne(
      { _id: d.productObjId },
      { $inc: { stock: d.quantity }, $set: { updated_at: new Date() } }
    ).catch(() => {});
  }
}

// Public safe order status lookup (no sensitive PII exposed)
router.get('/track/:orderNumber', async (req, res, next) => {
  try {
    const clean = String(req.params.orderNumber).trim().replace(/^#/, '').toUpperCase();
    if (!/^ORD-[A-Z0-9-]+$/.test(clean)) {
      return res.status(400).json({ error: 'Enter a valid order number (e.g. ORD-8841)' });
    }

    const { orders } = await getCollections();
    const order = await orders.findOne({ order_number: clean });
    if (!order) {
      return res.status(404).json({ error: `Order ${clean} was not found` });
    }

    return res.json({
      order: {
        orderNumber: order.order_number,
        status: order.status,
        subtotal: Number(order.subtotal),
        shippingFee: Number(order.shipping_fee),
        total: Number(order.total),
        createdAt: order.created_at,
        updatedAt: order.updated_at,
        items: (order.items || []).map((i) => ({
          name: i.name,
          quantity: Number(i.quantity),
          unit_price: Number(i.unit_price),
        })),
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/', requireAuth, validate(createOrderSchema), async (req, res, next) => {
  const userObjId = toObjectId(req.user.id);
  if (!userObjId) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  const { shippingAddress, phone, couponCode, items } = req.body;
  let products;
  const decremented = [];

  try {
    const collections = await getCollections();
    const { users, orders, offers, storeSettings } = collections;
    products = collections.products;
    let appliedOffer = null;
    if (couponCode) {
      appliedOffer = await offers.findOne({ code: couponCode, is_active: true });
      if (!appliedOffer) {
        return res.status(400).json({ error: `Offer code "${couponCode}" is invalid or inactive` });
      }
    }

    let subtotal = 0;
    const resolvedItems = [];

    for (const item of items) {
      const prodObjId = toObjectId(item.productId);
      if (!prodObjId) {
        await restoreStock(products, decremented);
        return res.status(400).json({ error: 'Invalid product ID' });
      }

      // Atomic conditional stock decrement avoids race-condition overselling across topologies.
      const decrementedProd = await products.findOneAndUpdate(
        { _id: prodObjId, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity }, $set: { updated_at: new Date() } },
        { returnDocument: 'before' }
      );

      if (!decrementedProd) {
        await restoreStock(products, decremented);
        const exists = await products.findOne({ _id: prodObjId }, { projection: { name: 1 } });
        if (!exists) {
          return res.status(404).json({ error: `Product ${item.productId} not found` });
        }
        return res.status(409).json({ error: `Insufficient stock for ${exists.name}` });
      }

      decremented.push({ productObjId: decrementedProd._id, quantity: item.quantity });
      const unitPrice = Number(decrementedProd.price);
      subtotal += unitPrice * item.quantity;
      resolvedItems.push({
        product_id: decrementedProd._id,
        name: decrementedProd.name,
        quantity: item.quantity,
        unit_price: unitPrice,
      });
    }

    const settingsDocs = await storeSettings
      .find({ setting_key: { $in: ['free_shipping_threshold', 'standard_shipping_fee'] } })
      .toArray();
    const settingsMap = Object.fromEntries(settingsDocs.map((s) => [s.setting_key, s.setting_value]));
    const rawThreshold = Number(settingsMap.free_shipping_threshold);
    const rawStdFee = Number(settingsMap.standard_shipping_fee);
    const threshold = Number.isFinite(rawThreshold) ? rawThreshold : 999;
    const stdFee = Number.isFinite(rawStdFee) ? rawStdFee : 79;

    const discountAmount = appliedOffer
      ? Math.round((subtotal * Number(appliedOffer.discount_percent)) / 100)
      : 0;
    const appliedCode = appliedOffer ? appliedOffer.code : null;

    const discountedSubtotal = Math.max(0, subtotal - discountAmount);
    const shippingFee = discountedSubtotal >= threshold ? 0 : stdFee;
    const total = discountedSubtotal + shippingFee;
    const orderNumber = `ORD-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const now = new Date();

    const orderResult = await orders.insertOne({
      order_number: orderNumber,
      user_id: userObjId,
      shipping_address_encrypted: encrypt(shippingAddress),
      phone_encrypted: encrypt(phone),
      subtotal,
      discount_amount: discountAmount,
      coupon_code: appliedCode,
      shipping_fee: shippingFee,
      total,
      status: 'Pending',
      items: resolvedItems,
      created_at: now,
      updated_at: now,
    });

    const userRow = await users.findOne({ _id: userObjId }, { projection: { name: 1, email: 1 } });
    if (userRow) {
      sendOrderConfirmationEmail({
        to: userRow.email,
        name: userRow.name,
        orderNumber,
        total,
        items: resolvedItems.map((i) => ({
          name: i.name,
          quantity: i.quantity,
          unitPrice: i.unit_price,
        })),
      });
    }

    return res.status(201).json({
      id: orderResult.insertedId.toHexString(),
      orderNumber,
      subtotal,
      discountAmount,
      couponCode: appliedCode,
      shippingFee,
      total,
      status: 'Pending',
    });
  } catch (err) {
    if (products) {
      await restoreStock(products, decremented);
    }
    return next(err);
  }
});

router.get('/my', requireAuth, async (req, res, next) => {
  try {
    const userObjId = toObjectId(req.user.id);
    if (!userObjId) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const { orders } = await getCollections();
    const rows = await orders.find({ user_id: userObjId }).sort({ _id: -1 }).toArray();

    const list = rows.map((o) => ({
      id: o._id.toHexString(),
      orderNumber: o.order_number,
      shippingAddress: decrypt(o.shipping_address_encrypted),
      phone: decrypt(o.phone_encrypted),
      subtotal: Number(o.subtotal),
      shippingFee: Number(o.shipping_fee),
      total: Number(o.total),
      status: o.status,
      createdAt: o.created_at,
    }));

    return res.json({ orders: list });
  } catch (err) {
    return next(err);
  }
});

router.get('/', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const { orders, users } = await getCollections();
    const rows = await orders.find().sort({ _id: -1 }).toArray();

    const userIds = [...new Set(rows.map((o) => o.user_id).filter(Boolean))];
    const userDocs = userIds.length
      ? await users.find({ _id: { $in: userIds } }, { projection: { name: 1, email: 1 } }).toArray()
      : [];
    const userMap = new Map(userDocs.map((u) => [u._id.toHexString(), u]));

    const list = rows.map((o) => {
      const cust = userMap.get(o.user_id?.toHexString?.() || '') || {};
      return {
        id: o._id.toHexString(),
        orderNumber: o.order_number,
        customerName: cust.name || 'Customer',
        customerEmail: cust.email || '',
        shippingAddress: decrypt(o.shipping_address_encrypted),
        phone: decrypt(o.phone_encrypted),
        subtotal: Number(o.subtotal),
        shippingFee: Number(o.shipping_fee),
        total: Number(o.total),
        status: o.status,
        createdAt: o.created_at,
      };
    });

    return res.json({ orders: list });
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id/status', requireAuth, requireAdmin, validate(statusSchema), async (req, res, next) => {
  try {
    const orderObjId = toObjectId(req.params.id);
    if (!orderObjId) {
      return res.status(400).json({ error: 'Invalid order ID' });
    }

    const { orders, users } = await getCollections();
    const updatedOrder = await orders.findOneAndUpdate(
      { _id: orderObjId },
      { $set: { status: req.body.status, updated_at: new Date() } },
      { returnDocument: 'after' }
    );
    if (!updatedOrder) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const cust = updatedOrder.user_id
      ? await users.findOne({ _id: updatedOrder.user_id }, { projection: { name: 1, email: 1 } })
      : null;
    if (cust) {
      sendOrderStatusEmail({
        to: cust.email,
        name: cust.name,
        orderNumber: updatedOrder.order_number,
        status: req.body.status,
      });
    }

    return res.json({ updated: true, id: orderObjId.toHexString(), status: req.body.status });
  } catch (err) {
    return next(err);
  }
});

export default router;
