import { Router } from 'express';
import { testDbConnection } from '../config/db.js';
import authRoutes from './auth.routes.js';
import productsRoutes from './products.routes.js';
import ordersRoutes from './orders.routes.js';
import newsletterRoutes from './newsletter.routes.js';
import storeRoutes from './store.routes.js';
import mediaRoutes from './media.routes.js';

const router = Router();

router.get('/health', async (_req, res) => {
  try {
    await testDbConnection();
    res.json({ status: 'ok', database: 'connected' });
  } catch (err) {
    res.status(503).json({ status: 'degraded', database: 'disconnected', error: err.message });
  }
});

router.use('/auth', authRoutes);
router.use('/products', productsRoutes);
router.use('/orders', ordersRoutes);
router.use('/newsletter', newsletterRoutes);
router.use('/media', mediaRoutes);
router.use('/', storeRoutes);

export default router;
