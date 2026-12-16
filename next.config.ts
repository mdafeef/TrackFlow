import type {NextConfig} from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  // Allow access to remote image placeholder.
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**', // This allows any path under the hostname
      },
    ],
  },
  output: 'standalone',
  serverExternalPackages: ['socket.io-client'],
  transpilePackages: ['motion'],
  async rewrites() {
    const tabPaths = [
      '/dashboard',
      '/Dashboard',
      '/consignments',
      '/Consignments',
      '/data',
      '/Data',
      '/batches',
      '/Batches',
      '/analytics',
      '/Analytics',
      '/labels',
      '/Labels',
      '/settings',
      '/Settings',
      '/profile',
      '/Profile',
      '/carriers',
      '/Carriers',
      '/couriers',
      '/Couriers',
      '/features',
      '/Features',
      '/faq',
      '/FAQ',
      '/track',
      '/Track',
    ];
    return tabPaths.map((source) => ({
      source,
      destination: `/?__tf_path=${encodeURIComponent(source.toLowerCase())}`,
    }));
  },
  webpack: (config, {dev}) => {
    // HMR is disabled in AI Studio via DISABLE_HMR env var.
    // Do not modify—file watching is disabled to prevent flickering during agent edits.
    if (dev && process.env.DISABLE_HMR === 'true') {
      config.watchOptions = {
        ignored: /.*/,
      };
    }
    return config;
  },
};

export default nextConfig;
