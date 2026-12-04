import sgMail from '@sendgrid/mail';

function getEmailConfig() {
  const apiKey = (process.env.SENDGRID_API_KEY || '').trim();
  const fromEmail = (process.env.SENDGRID_FROM_EMAIL || 'support@adivena.com').trim();
  return { apiKey, fromEmail };
}

export function isEmailConfigured() {
  const { apiKey } = getEmailConfig();
  return (
    Boolean(apiKey) &&
    apiKey.startsWith('SG.') &&
    apiKey !== 'SG.your-sendgrid-api-key'
  );
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapHtml(title, bodyHtml) {
  return `
    <div style="font-family:'Inter',Arial,sans-serif;background:#FAF6F0;padding:32px 16px;color:#4A3425;">
      <div style="max-width:560px;margin:0 auto;background:#FDFBF7;border:1px solid #EAE0D5;border-radius:20px;padding:32px;">
        <p style="margin:0 0 6px;font-size:11px;letter-spacing:0.22em;text-transform:uppercase;color:#5E7043;font-weight:700;">
          ADIVENA BABY ESSENTIALS
        </p>
        <h1 style="margin:0 0 16px;font-family:Georgia,serif;font-size:26px;color:#4A3425;">
          ${escapeHtml(title)}
        </h1>
        <div style="font-size:14px;line-height:1.6;color:#6F4E37;">
          ${bodyHtml}
        </div>
        <hr style="border:none;border-top:1px solid #EAE0D5;margin:24px 0;" />
        <p style="margin:0;font-size:12px;color:#7C6A5A;">
          Little Beginnings, Endless Love. • Need help? Reply to support@adivena.com
        </p>
      </div>
    </div>
  `;
}

export async function sendEmail({ to, subject, html, text }) {
  if (!isEmailConfigured()) {
    console.info(`[SendGrid] Email skipped (placeholder/missing API key) -> ${to} | ${subject}`);
    return { sent: false, reason: 'not_configured' };
  }

  const { apiKey, fromEmail } = getEmailConfig();
  sgMail.setApiKey(apiKey);

  await sgMail.send({
    to,
    from: { email: fromEmail, name: 'Adivena Baby Essentials' },
    subject,
    text: text || subject,
    html,
  });

  return { sent: true };
}

export function sendWelcomeEmail({ to, name }) {
  return sendEmail({
    to,
    subject: 'Welcome to Adivena Baby Essentials!',
    html: wrapHtml(
      `Welcome, ${name}!`,
      `<p>Thank you for joining the Adivena family. Explore soft organic cotton rompers, breathable muslin swaddles, and gentle newborn essentials curated for your little one's first year.</p>`
    ),
  }).catch((err) => console.error('[SendGrid Welcome Error]', err.message));
}

export function sendOrderConfirmationEmail({ to, name, orderNumber, total, items = [] }) {
  const listHtml = items
    .map(
      (i) =>
        `<li>${escapeHtml(i.name || 'Baby Essential')} × ${Number(i.quantity) || 0} — ₹${(Number(i.unitPrice) || 0) * (Number(i.quantity) || 0)}</li>`
    )
    .join('');

  return sendEmail({
    to,
    subject: `Order Confirmed: ${orderNumber} — Adivena`,
    html: wrapHtml(
      `Order ${orderNumber} Confirmed`,
      `<p>Hi ${escapeHtml(name || 'Parent')}, thank you for your order!</p>
       <ul>${listHtml}</ul>
       <p><strong>Total Paid: ₹${Number(total) || 0}</strong></p>
       <p>We will notify you once your parcel ships.</p>`
    ),
  }).catch((err) => console.error('[SendGrid Order Error]', err.message));
}

export function sendOrderStatusEmail({ to, name, orderNumber, status }) {
  return sendEmail({
    to,
    subject: `Order ${orderNumber} is now ${status} — Adivena`,
    html: wrapHtml(
      `Order Update: ${status}`,
      `<p>Hi ${escapeHtml(name || 'Parent')}, your Adivena order <strong>${escapeHtml(orderNumber)}</strong> status has been updated to <strong>${escapeHtml(status)}</strong>.</p>`
    ),
  }).catch((err) => console.error('[SendGrid Status Error]', err.message));
}

export function sendContactConfirmationEmail({ to, name, subject }) {
  return sendEmail({
    to,
    subject: `We received your message: ${subject}`,
    html: wrapHtml(
      'Thank You for Reaching Out',
      `<p>Hi ${escapeHtml(name)}, our parent care team has received your inquiry regarding <strong>${escapeHtml(subject)}</strong> and will reply within 24 hours.</p>`
    ),
  }).catch((err) => console.error('[SendGrid Contact Error]', err.message));
}

export function sendNewsletterWelcomeEmail({ to }) {
  return sendEmail({
    to,
    subject: 'Welcome to the Adivena Family!',
    html: wrapHtml(
      'You’re on the List!',
      `<p>Thank you for subscribing to Adivena Baby Essentials. Watch your inbox for gentle parenting tips, new arrivals, and exclusive seasonal bundles.</p>`
    ),
  }).catch((err) => console.error('[SendGrid Newsletter Error]', err.message));
}
