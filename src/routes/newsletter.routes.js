import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { sendNewsletterWelcomeEmail } from '../services/emailService.js';

const router = Router();

const subscribeSchema = z.object({
  email: z.string().trim().email().max(190).toLowerCase(),
});

router.post('/', validate(subscribeSchema), async (req, res, next) => {
  try {
    await pool.execute(
      'INSERT IGNORE INTO newsletter_subscribers (email) VALUES (?)',
      [req.body.email]
    );
    sendNewsletterWelcomeEmail({ to: req.body.email });
    return res.status(201).json({
      subscribed: true,
      email: req.body.email,
      message: 'Welcome to the Adivélle family!',
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
