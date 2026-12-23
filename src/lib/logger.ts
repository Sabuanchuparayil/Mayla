import pino from 'pino';

/**
 * One JSON object per line on stdout, which is what Docker/Coolify collect and
 * what a log search can filter on. Secrets that could end up in a logged object
 * are redacted by path rather than trusted to be absent.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  base: { service: 'mayla' },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: ['*.password', '*.token', '*.accessToken', '*.refreshToken', '*.authorization', 'headers.authorization', 'headers.cookie'],
    censor: '[redacted]',
  },
});
