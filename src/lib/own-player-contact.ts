import "server-only";
import { getCurrentUser } from "@/src/lib/auth";
import { prisma } from "@/src/lib/prisma";

export async function getOwnPlayerContact(playerId: string) {
  const viewer = await getCurrentUser();
  if (!viewer) return null;
  const profile = await prisma.player.findFirst({
    where: { id: playerId, userId: viewer.id },
    select: { contactEmail: true, contactPhone: true }
  });
  return profile ? { email: viewer.email || profile.contactEmail, phone: viewer.phone ?? profile.contactPhone } : null;
}
