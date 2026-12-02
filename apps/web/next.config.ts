import type { NextConfig } from 'next';

const apiInternalUrl = process.env.API_INTERNAL_URL || 'http://127.0.0.1:4000';

const nextConfig: NextConfig = {
  output: 'standalone',
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${apiInternalUrl}/api/:path*` },
      { source: '/api-docs', destination: `${apiInternalUrl}/api-docs/` },
      { source: '/api-docs/:path*', destination: `${apiInternalUrl}/api-docs/:path*` },
      { source: '/openapi.json', destination: `${apiInternalUrl}/openapi.json` },
      { source: '/uploads/:path*', destination: `${apiInternalUrl}/uploads/:path*` },
    ];
  },
};

export default nextConfig;
