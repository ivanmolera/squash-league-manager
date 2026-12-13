import type { Prisma } from "@prisma/client";
import excludedClubs from "../../data/excluded-census-clubs.json" with { type: "json" };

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
  ...activeClubWhere,
  censusId: { notIn: excludedClubs },
  federation: { is: { code: "CAT", active: true } },
  censusAvailableCourts: { gt: 0 }
} satisfies Prisma.ClubWhereInput;

export function isClubEffectivelyActive(club: { active: boolean; federation?: { active: boolean } | null }) {
  return club.active && (club.federation?.active ?? true);
}
