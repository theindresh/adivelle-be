export function notFound(req, res) {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

export function errorHandler(err, req, res, _next) {
  const status = err.statusCode || err.status || 500;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd && status >= 500) {
    console.error('[Error]', err);
  }

  const message =
    err.type === 'entity.parse.failed'
      ? 'Invalid JSON payload'
      : status === 500 && isProd
      ? 'Internal server error'
      : err.message || 'Internal server error';

  res.status(status).json({ error: message });
}
