export function notFound(req, res) {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

export function errorHandler(err, req, res, _next) {
  const status = err.statusCode || 500;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    console.error('[Error]', err);
  }

  res.status(status).json({
    error: status === 500 && isProd ? 'Internal server error' : err.message || 'Internal server error',
  });
}
