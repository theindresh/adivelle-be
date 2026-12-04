# adivena-be

Backend REST API for **Adivena Baby Essentials** powered by Express, official `mongodb` Node.js driver (MongoDB Atlas), Zod validation, JWT authentication, AES-256-GCM field encryption, Cloudinary media storage, and SendGrid email notifications.

## Setup & Scripts

```bash
npm install
npm run db:init
npm run dev
```

- `npm run db:init` — Creates `$jsonSchema` validators and indexes across all 10 collections in MongoDB and seeds initial categories, products, settings, offers, and admin account (`admin@adivelle.in` / `Admin@123`).
- `npm run start` — Starts the production server on `PORT` (default `5000`).
- `npm run test:coverage` — Runs security, unit, and MongoDB Atlas integration tests (`25/25`).

## Environment Variables

See `.env.example` for all required variables (`MONGODB_URI`, `MONGODB_DB_NAME=adivena`, `CORS_ORIGINS`, `JWT_SECRET`, `ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `CLOUDINARY_*`, `SENDGRID_*`).

## Deployment (Render)

Includes `render.yaml` (`healthCheckPath: /api/health`) and `app.set('trust proxy', 1)` for rate limiting behind cloud proxies.
