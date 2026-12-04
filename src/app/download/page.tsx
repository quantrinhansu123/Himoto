import type { Metadata } from 'next';
import { generateQrCode } from '@/lib/qr-svg';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Tải ứng dụng Himoto Nội bộ',
  description: 'Quét mã QR hoặc tải trực tiếp ứng dụng Himoto cho nhân viên Android và iOS.',
};

const DEFAULT_VERSION = '1.0.13';
const DEFAULT_APK_URL = 'https://github.com/quantrinhansu123/Himoto/releases/download/android-v1.0.13/Himoto-1.0.13-android-release.apk';

function cleanUrl(raw: string | undefined, fallback = ''): string {
  const trimmed = (raw || '').trim();
  return /^https:\/\/\S{1,2000}$/.test(trimmed) ? trimmed : fallback;
}

export default function DownloadAppPage() {
  const version = (process.env.HIMOTO_MOBILE_LATEST_VERSION || DEFAULT_VERSION).trim() || DEFAULT_VERSION;
  const androidUrl = cleanUrl(process.env.HIMOTO_MOBILE_ANDROID_DOWNLOAD_URL, DEFAULT_APK_URL);
  const iosUrl = cleanUrl(process.env.HIMOTO_MOBILE_IOS_DOWNLOAD_URL, '');
  const qr = generateQrCode(androidUrl);

  return (
    <main
      style={{
        minHeight: '100vh',
        background: 'linear-gradient(180deg, #FFF5F5 0%, #F6F7F9 48%, #F6F7F9 100%)',
        color: '#171717',
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        padding: '32px 16px 56px',
      }}
    >
      <div style={{ maxWidth: 680, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {/* Header */}
        <header style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 16px',
              borderRadius: 999,
              background: '#FFFFFF',
              border: '1px solid #FECACA',
              boxShadow: '0 2px 8px rgba(211, 47, 47, 0.08)',
            }}
          >
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 999,
                background: '#D32F2F',
                display: 'inline-block',
              }}
            />
            <span style={{ fontWeight: 800, letterSpacing: 0.5, fontSize: 14, color: '#D32F2F' }}>
              HIMOTO STAFF · v{version}
            </span>
          </div>

          <h1 style={{ margin: 0, fontSize: 30, fontWeight: 800, letterSpacing: -0.6, lineHeight: 1.2 }}>
            Tải ứng dụng Himoto cho nhân viên
          </h1>
          <p style={{ margin: 0, color: '#525252', fontSize: 15, lineHeight: 1.6, maxWidth: 520 }}>
            Quét mã QR bằng camera điện thoại Android hoặc bấm nút tải trực tiếp bên dưới để cài đặt bản chính thức mới nhất.
          </p>
        </header>

        {/* QR & Download Card */}
        <section
          style={{
            background: '#FFFFFF',
            borderRadius: 20,
            border: '1px solid #E5E7EB',
            padding: '28px 24px',
            boxShadow: '0 6px 24px rgba(15, 23, 42, 0.06)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 20,
          }}
        >
          <div
            style={{
              padding: 16,
              background: '#FFFFFF',
              borderRadius: 16,
              border: '2px solid #F3F4F6',
              boxShadow: '0 2px 10px rgba(0,0,0,0.04)',
            }}
          >
            <svg
              width={220}
              height={220}
              viewBox={`0 0 ${qr.viewBoxSize} ${qr.viewBoxSize}`}
              role="img"
              aria-label={`Mã QR tải Himoto Android phiên bản ${version}`}
              style={{ display: 'block' }}
            >
              <rect width={qr.viewBoxSize} height={qr.viewBoxSize} fill="#FFFFFF" />
              <path d={qr.svgPath} fill="#111827" />
            </svg>
          </div>

          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 4 }}>
            <strong style={{ fontSize: 16, color: '#111827' }}>Quét mã QR để tải APK Android</strong>
            <span style={{ fontSize: 13, color: '#6B7280' }}>
              Phiên bản {version} · Đã ký phát hành chính thức · Hỗ trợ cập nhật OTA 1 chạm
            </span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, width: '100%', justifyContent: 'center' }}>
            <a
              href={androidUrl}
              style={{
                flex: '1 1 240px',
                textAlign: 'center',
                padding: '14px 20px',
                borderRadius: 12,
                background: '#D32F2F',
                color: '#FFFFFF',
                fontWeight: 700,
                fontSize: 15,
                textDecoration: 'none',
                boxShadow: '0 4px 12px rgba(211, 47, 47, 0.25)',
              }}
            >
              Tải xuống APK Android (v{version})
            </a>

            {iosUrl ? (
              <a
                href={iosUrl}
                style={{
                  flex: '1 1 220px',
                  textAlign: 'center',
                  padding: '14px 20px',
                  borderRadius: 12,
                  background: '#111827',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: 15,
                  textDecoration: 'none',
                }}
              >
                Cài đặt bản iOS (TestFlight)
              </a>
            ) : (
              <div
                style={{
                  flex: '1 1 220px',
                  textAlign: 'center',
                  padding: '14px 20px',
                  borderRadius: 12,
                  background: '#F3F4F6',
                  color: '#6B7280',
                  fontWeight: 600,
                  fontSize: 14,
                  border: '1px dashed #D1D5DB',
                }}
              >
                Bản iOS (iPhone) đang chuẩn bị
              </div>
            )}
          </div>
        </section>

        {/* 3-Step Quick Onboarding */}
        <section
          style={{
            background: '#FFFFFF',
            borderRadius: 18,
            border: '1px solid #E5E7EB',
            padding: '22px 24px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 800 }}>Cài đặt & bật thông báo trong 3 bước</h2>
          <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14, lineHeight: 1.6, color: '#374151' }}>
            <li>
              <strong>Tải và mở file APK:</strong> Nếu Android hỏi <em>&ldquo;Cho phép cài ứng dụng không rõ nguồn gốc&rdquo;</em>, chọn <strong>Cho phép</strong> cho trình duyệt rồi bấm <strong>Cài đặt</strong>.
            </li>
            <li>
              <strong>Đăng nhập tài khoản nhân viên:</strong> Dùng đúng tài khoản quản lý nội bộ Himoto (có thể bật mở khóa nhanh bằng Vân tay / Face ID trong tab <strong>Tài khoản</strong>).
            </li>
            <li>
              <strong>Bật thông báo đẩy (để nhận lịch ca làm & điều chuyển khi khóa máy):</strong> Mở biểu tượng <strong>Chuông</strong> góc trên phải → bấm <strong>Bật thông báo ngay</strong>. Trên máy Samsung / Xiaomi / Oppo, đặt mục <strong>Pin ứng dụng Himoto → Không hạn chế</strong> để không bị trễ thông báo.
            </li>
          </ol>
        </section>
      </div>
    </main>
  );
}
