import { proposeMatchAction } from "@/app/admin/actions";
import { getCurrentUser } from "@/src/lib/auth";
import { courtDateKey } from "@/src/lib/court-booking-time";

function back(location: string) {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || URL.canParse(origin) === false || new URL(origin).host !== request.headers.get("host")) {
    return new Response(null, { status: 403 });
  }
  if (!await getCurrentUser()) return back("/login?next=%2Fopen-matches");
  const form = await request.formData().catch(() => null);
  const id = form?.get("clubId");
  if (!form || typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return back("/open-matches");
  try {
    return back(await proposeMatchAction(form));
  } catch (error) {
    console.warn("Court match proposal rejected", error instanceof Error ? error.name : "UnknownError");
    const start = new Date(String(form.get("startsAt")));
    const date = Number.isFinite(+start) ? "bookingDate=" + courtDateKey(start) + "&" : "";
    return back(`/clubs/${id}?${date}bookingNotice=proposalFailed#reservas`);
  }
}
