import type { Prisma } from "@prisma/client";

export const activePlayerWhere = {
  active: true,
  isSportsProfile: true,
  mergedIntoPlayerId: null
} satisfies Prisma.PlayerWhereInput;

export const activeClubWhere = {
  active: true,
  OR: [
    { federationId: null },
    { federation: { is: { active: true } } }
  ]
} satisfies Prisma.ClubWhereInput;

export const activeFederationWhere = {
  active: true
} satisfies Prisma.FederationWhereInput;

export const catalunyaCatalogueWhere = {
  AND: [activeClubWhere,
    { OR: [{ censusId: { not: null } }, { province: { in: ["Barcelona", "Girona", "Lleida", "Tarragona"] } }, { federation: { is: { code: "CAT" } } }] },
    { OR: [{ censusAvailableCourts: null }, { censusAvailableCourts: { gt: 0 } }] }
  ]
} satisfies Prisma.ClubWhereInput;

export function isClubEffectivelyActive(club: { active: boolean; federation?: { active: boolean } | null }) {
  return club.active && (club.federation?.active ?? true);
}
