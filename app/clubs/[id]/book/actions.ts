"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { reserveCourtAction } from "@/app/admin/actions";

export async function confirmCourtBookingAction(formData: FormData) {
  try {
    await reserveCourtAction(formData);
  } catch (error) {
    unstable_rethrow(error);
    console.error("Court booking confirmation failed", error instanceof Error ? error.message : "Unknown error");
    const clubId = formData.get("clubId")?.toString() ?? "";
    if (!/^[a-f0-9-]{36}$/i.test(clubId)) redirect("/admin/clubs");
    redirect(`/clubs/${clubId}?bookingNotice=unavailable#reservas`);
  }
}
