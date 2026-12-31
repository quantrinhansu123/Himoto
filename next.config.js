/** @type {import('next').NextConfig} */
module.exports = {
  reactStrictMode: true,
  compress: true,
  output: 'standalone',
  outputFileTracingRoot: __dirname,
  experimental: {
    optimizePackageImports: ['lucide-react'],
  },
  outputFileTracingIncludes: {
    '/api/auth/record-photos/*/*/*': ['./server-assets/telegram-ffmpeg.gz'],
    '/api/mobile/v1/record-media/*/*/*/*/*/video': ['./server-assets/telegram-ffmpeg.gz'],
    '/api/auth/shift-reports/*/media/*': ['./server-assets/telegram-ffmpeg.gz'],
    '/api/mobile/v1/shift-reports/*/media/*': ['./server-assets/telegram-ffmpeg.gz'],
    '/huong-dan': ['./docs/huong-dan-su-dung/HUONG-DAN-SU-DUNG-HIMOTO.md'],
    '/api/mobile/v1/contracts/*/print': ['./src/styles/contract-print.css'],
    '/api/mobile/v1/battery-contracts/*/print': ['./src/styles/contract-print.css'],
  },
};
