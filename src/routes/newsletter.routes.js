import { Router } from 'express';
import { z } from 'zod';
import { getCollections } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { sendNewsletterWelcomeEmail } from '../services/emailService.js';

const router = Router();

const subscribeSchema = z.object({
  email: z.string().trim().email().max(190).toLowerCase(),
});

router.post('/', validate(subscribeSchema), async (req, res, next) => {
  try {
    const { newsletterSubscribers } = await getCollections();
    await newsletterSubscribers.updateOne(
      { email: req.body.email },
      { $setOnInsert: { email: req.body.email, created_at: new Date() } },
      { upsert: true }
    );
    sendNewsletterWelcomeEmail({ to: req.body.email });
    return res.status(201).json({
      subscribed: true,
      email: req.body.email,
      message: 'Welcome to the Adivena family!',
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
