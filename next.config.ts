import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(self)' },
];

const nextConfig: NextConfig = {
  // A self-contained server folder with only the node_modules the app uses,
  // instead of shipping the whole dependency tree into the image.
  output: 'standalone',
  // Next copies traced files into `.next/standalone`. Local `.env` must never
  // ship with that folder: production reads secrets from the runtime instead.
  outputFileTracingExcludes: {
    '/*': ['.env', '.env.*'],
  },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/((?!_next/static|_next/image|favicon\\.ico|icon\\.svg|sw\\.js|manifest\\.webmanifest).*)',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
