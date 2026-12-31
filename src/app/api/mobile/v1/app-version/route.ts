import { NextRequest } from "next/server";
import { assertMobileRequest } from "@/lib/server/mobile-session";
import { mobileFailure, mobileJson } from "@/lib/server/mobile-response";
import { parseSemver, type MobileAppVersionPolicy } from "../../../../../../shared/mobile-app-version";

export const runtime = "nodejs";
export const maxDuration = 10;

const cleanVersion = (raw: string | undefined, fallback = "") => {
  const trimmed = (raw || "").trim();
  return parseSemver(trimmed) ? trimmed : fallback;
};

const cleanUrl = (raw: string | undefined) => {
  const trimmed = (raw || "").trim();
  return /^https:\/\/\S{1,2000}$/.test(trimmed) ? trimmed : "";
};

export async function GET(request: NextRequest) {
  try {
    assertMobileRequest(request);
    const policy: MobileAppVersionPolicy = {
      minVersion: cleanVersion(process.env.HIMOTO_MOBILE_MIN_VERSION, ""),
      latestVersion: cleanVersion(process.env.HIMOTO_MOBILE_LATEST_VERSION, "1.0.13"),
      androidDownloadUrl: cleanUrl(process.env.HIMOTO_MOBILE_ANDROID_DOWNLOAD_URL) || "https://himoto.vercel.app/download",
      iosDownloadUrl: cleanUrl(process.env.HIMOTO_MOBILE_IOS_DOWNLOAD_URL),
      message: (
        process.env.HIMOTO_MOBILE_UPDATE_MESSAGE ||
        "Đã có phiên bản Himoto mới. Vui lòng cập nhật để đồng bộ giao diện và đầy đủ tính năng với Web."
      )
        .trim()
        .slice(0, 500),
      checkedAt: new Date().toISOString(),
    };
    const response = mobileJson(policy);
    response.headers.set("Cache-Control", "private, max-age=300");
    return response;
  } catch (error) {
    return mobileFailure(error);
  }
}
