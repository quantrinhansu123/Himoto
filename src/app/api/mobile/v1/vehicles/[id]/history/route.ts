import { NextRequest } from "next/server";
import { requireMobileSession } from "@/lib/server/mobile-session";
import { exportMobileVehicleHistory, readMobileVehicleHistory } from "@/lib/server/mobile-vehicles";
import { mobileFailure, mobileJson } from "@/lib/server/mobile-response";
export const runtime = "nodejs";
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try { const { user } = await requireMobileSession(request); const { id } = await context.params; const params = new URLSearchParams(request.nextUrl.searchParams); if (params.get('export') === '1' && params.getAll('export').length === 1) { params.delete('export'); return mobileJson(await exportMobileVehicleHistory(user, id, params)); } return mobileJson(await readMobileVehicleHistory(user, id, params)); }
  catch (error) { return mobileFailure(error); }
}
