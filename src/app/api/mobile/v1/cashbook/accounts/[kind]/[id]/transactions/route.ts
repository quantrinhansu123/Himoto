import { NextRequest } from "next/server";
import { requireMobileSession } from "@/lib/server/mobile-session";
import { exportMobileCashbookTransactions, readMobileCashbookTransactions } from "@/lib/server/mobile-cashbook";
import { mobileJson, mobileFailure } from "@/lib/server/mobile-response";
export const runtime = "nodejs";
export async function GET(request: NextRequest, context: { params: Promise<{ kind: string; id: string }> }) {
  try { const { user } = await requireMobileSession(request); const { kind, id } = await context.params; const params = request.nextUrl.searchParams; return mobileJson(params.has('export') ? await exportMobileCashbookTransactions(user, kind, id, params) : await readMobileCashbookTransactions(user, kind, id, params)); }
  catch (error) { return mobileFailure(error); }
}
