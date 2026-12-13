"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { acceptMatchProposalAction } from "@/app/admin/actions";
import { getCurrentUser } from "@/src/lib/auth";
import { requireFeature } from "@/src/lib/features";
import { getBookingPlayer } from "@/src/lib/booking-player";
import { visibleMatchClubs } from "@/src/lib/open-matches";
import { catalunyaCatalogueWhere } from "@/src/lib/entity-activity";
import { prisma } from "@/src/lib/prisma";

export async function joinOpenMatch(form: FormData) {
  try {
    await acceptMatchProposalAction(form);
  } catch (error) {
    unstable_rethrow(error);
    redirect("/open-matches?notice=unavailable");
  }
}

export async function chooseMatchClub(form: FormData) {
  await Promise.all([requireFeature("match_proposals"), requireFeature("court_bookings")]);
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=%2Fopen-matches");
  const player = await getBookingPlayer(user.id);
  const id = form.get("clubId");
  if (!player?.active || typeof id !== "string" || !/^[\da-f-]{36}$/i.test(id)) redirect("/open-matches?notice=unavailable");
  const club = await prisma.club.findFirst({ where: { id, managesCourtBookings: true, availableCourts: { gt: 0 },
    AND: [catalunyaCatalogueWhere, visibleMatchClubs(player)] }, select: { id: true } });
  if (!club) redirect("/open-matches?notice=unavailable");
  redirect(`/clubs/${club.id}#reservas`);
}
