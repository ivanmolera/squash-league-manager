import "server-only";
import { prisma } from "@/src/lib/prisma";

export function getBookingPlayer(userId: string, now = new Date()) {
  return prisma.player.findFirst({
    where: { userId, isSportsProfile: true, mergedIntoPlayerId: null },
    select: {
      id: true, active: true, skillLevel: true, skillLevelConfirmed: true,
      memberships: { where: { toDate: null, season: { startsAt: { lte: now }, endsAt: { gte: now } } }, select: { clubId: true } }
    }
  });
}
