import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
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
        productId: z.coerce.number().int().positive(),
        quantity: z.coerce.number().int().min(1).max(20),
      })
    )
    .min(1),
});

const statusSchema = z.object({
  status: z.enum(['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled']),
});

// Public safe order status lookup (no sensitive PII exposed)
router.get('/track/:orderNumber', async (req, res, next) => {
  try {
    const clean = String(req.params.orderNumber).trim().replace(/^#/, '').toUpperCase();
    if (!/^ORD-[A-Z0-9-]+$/.test(clean)) {
      return res.status(400).json({ error: 'Enter a valid order number (e.g. ORD-8841)' });
    }

    const [rows] = await pool.execute(
      `SELECT o.id, o.order_number, o.subtotal, o.shipping_fee, o.total, o.status, o.created_at, o.updated_at
       FROM orders o WHERE UPPER(o.order_number) = ?`,
      [clean]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: `Order ${clean} was not found` });
    }

    const order = rows[0];
    const [items] = await pool.execute(
      `SELECT p.name, oi.quantity, oi.unit_price
       FROM order_items oi JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = ?`,
      [order.id]
    );

    return res.json({
      order: {
        orderNumber: order.order_number,
        status: order.status,
        subtotal: Number(order.subtotal),
        shippingFee: Number(order.shipping_fee),
        total: Number(order.total),
        createdAt: order.created_at,
        updatedAt: order.updated_at,
        items,
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/', requireAuth, validate(createOrderSchema), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const { shippingAddress, phone, couponCode, items } = req.body;
    await conn.beginTransaction();

    let subtotal = 0;
    const resolvedItems = [];

    for (const item of items) {
      const [rows] = await conn.execute(
        'SELECT id, name, price, stock FROM products WHERE id = ? FOR UPDATE',
        [item.productId]
      );
      if (rows.length === 0) {
        await conn.rollback();
        return res.status(404).json({ error: `Product ${item.productId} not found` });
      }
      const prod = rows[0];
      if (prod.stock < item.quantity) {
        await conn.rollback();
        return res.status(409).json({ error: `Insufficient stock for ${prod.name}` });
      }
      const lineTotal = Number(prod.price) * item.quantity;
      subtotal += lineTotal;
      resolvedItems.push({ ...item, name: prod.name, unitPrice: Number(prod.price) });

      await conn.execute('UPDATE products SET stock = stock - ? WHERE id = ?', [
        item.quantity,
        prod.id,
      ]);
    }

    const [[thresholdRow]] = await conn.query(
      "SELECT setting_value FROM store_settings WHERE setting_key = 'free_shipping_threshold'"
    );
    const [[feeRow]] = await conn.query(
      "SELECT setting_value FROM store_settings WHERE setting_key = 'standard_shipping_fee'"
    );
    const threshold = Number(thresholdRow?.setting_value || 999);
    const stdFee = Number(feeRow?.setting_value || 79);

    let discountAmount = 0;
    let appliedCode = null;
    if (couponCode) {
      const [offerRows] = await conn.execute(
        'SELECT code, discount_percent FROM offers WHERE UPPER(code) = ? AND is_active = 1',
        [couponCode]
      );
      if (offerRows.length === 0) {
        await conn.rollback();
        return res.status(400).json({ error: `Offer code "${couponCode}" is invalid or inactive` });
      }
      discountAmount = Math.round((subtotal * Number(offerRows[0].discount_percent)) / 100);
      appliedCode = offerRows[0].code;
    }

    const discountedSubtotal = Math.max(0, subtotal - discountAmount);
    const shippingFee = discountedSubtotal >= threshold ? 0 : stdFee;
    const total = discountedSubtotal + shippingFee;
    const orderNumber = `ORD-${Date.now().toString().slice(-6)}`;

    const [orderRes] = await conn.execute(
      `INSERT INTO orders (order_number, user_id, shipping_address_encrypted, phone_encrypted, subtotal, discount_amount, coupon_code, shipping_fee, total, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
      [orderNumber, req.user.id, encrypt(shippingAddress), encrypt(phone), subtotal, discountAmount, appliedCode, shippingFee, total]
    );

    for (const ri of resolvedItems) {
      await conn.execute(
        'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)',
        [orderRes.insertId, ri.productId, ri.quantity, ri.unitPrice]
      );
    }

    await conn.commit();

    const [[userRow]] = await conn.execute('SELECT name, email FROM users WHERE id = ?', [req.user.id]);
    if (userRow) {
      sendOrderConfirmationEmail({
        to: userRow.email,
        name: userRow.name,
        orderNumber,
        total,
        items: resolvedItems,
      });
    }

    return res.status(201).json({
      id: orderRes.insertId,
      orderNumber,
      subtotal,
      discountAmount,
      couponCode: appliedCode,
      shippingFee,
      total,
      status: 'Pending',
    });
  } catch (err) {
    await conn.rollback();
    return next(err);
  } finally {
    conn.release();
  }
});

router.get('/my', requireAuth, async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT id, order_number, shipping_address_encrypted, phone_encrypted, subtotal, shipping_fee, total, status, created_at
       FROM orders WHERE user_id = ? ORDER BY id DESC`,
      [req.user.id]
    );

    const orders = rows.map((o) => ({
      id: o.id,
      orderNumber: o.order_number,
      shippingAddress: decrypt(o.shipping_address_encrypted),
      phone: decrypt(o.phone_encrypted),
      subtotal: Number(o.subtotal),
      shippingFee: Number(o.shipping_fee),
      total: Number(o.total),
      status: o.status,
      createdAt: o.created_at,
    }));

    return res.json({ orders });
  } catch (err) {
    return next(err);
  }
});

router.get('/', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT o.id, o.order_number, u.name AS customer_name, u.email AS customer_email,
              o.shipping_address_encrypted, o.phone_encrypted, o.subtotal, o.shipping_fee, o.total, o.status, o.created_at
       FROM orders o
       JOIN users u ON u.id = o.user_id
       ORDER BY o.id DESC`
    );

    const orders = rows.map((o) => ({
      id: o.id,
      orderNumber: o.order_number,
      customerName: o.customer_name,
      customerEmail: o.customer_email,
      shippingAddress: decrypt(o.shipping_address_encrypted),
      phone: decrypt(o.phone_encrypted),
      subtotal: Number(o.subtotal),
      shippingFee: Number(o.shipping_fee),
      total: Number(o.total),
      status: o.status,
      createdAt: o.created_at,
    }));

    return res.json({ orders });
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id/status', requireAuth, requireAdmin, validate(statusSchema), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid order ID' });
    }
    const [result] = await pool.execute('UPDATE orders SET status = ? WHERE id = ?', [
      req.body.status,
      id,
    ]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const [[ordInfo]] = await pool.execute(
      `SELECT o.order_number, u.name, u.email
       FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`,
      [id]
    );
    if (ordInfo) {
      sendOrderStatusEmail({
        to: ordInfo.email,
        name: ordInfo.name,
        orderNumber: ordInfo.order_number,
        status: req.body.status,
      });
    }

    return res.json({ updated: true, id, status: req.body.status });
  } catch (err) {
    return next(err);
  }
});

export default router;
