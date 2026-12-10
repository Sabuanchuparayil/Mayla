import type { MetadataRoute } from 'next';
import { getAppBaseUrl } from '@/lib/app-url';

export default function robots(): MetadataRoute.Robots {
  const base = getAppBaseUrl();
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/api/', '/img/', '/settings', '/discover', '/chat', '/profile', '/likes', '/onboarding'] }],
    sitemap: `${base}/sitemap.xml`,
  };
}
