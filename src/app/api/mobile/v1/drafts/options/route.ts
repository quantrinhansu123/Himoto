import { NextRequest } from "next/server";
import { requireMobileSession } from "@/lib/server/mobile-session";
import { readMobileContractPrintOptions } from "@/lib/server/mobile-contract-edit";
import { readMobileDraftOptions } from "@/lib/server/mobile-drafts";
import { mobileJson, mobileFailure } from "@/lib/server/mobile-response";
export const runtime = "nodejs";
export const maxDuration = 30;
export async function GET(request: NextRequest) {
  try {
    const { user } = await requireMobileSession(request);
    const printId = request.nextUrl.searchParams.get('for_print');
    return mobileJson(await (printId === null ? readMobileDraftOptions(user) : readMobileContractPrintOptions(user, printId)));
  } catch (error) {
    return mobileFailure(error);
  }
}
