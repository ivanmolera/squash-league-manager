import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();
const name = "CAMPIONAT DE CATALUNYA PER EQUIPS ESQUAIX";
try {
  const startsAt = new Date("2026-12-11T00:00:00Z");
  const endsAt = new Date("2026-12-12T22:59:59Z");
  const existing = await db.competition.findFirst({
    where: { type: "tournament", name: { contains: "CATALUNYA PER EQUIPS", mode: "insensitive" },
      startsAt: { gte: new Date("2026-09-01"), lt: new Date("2027-09-01") } }
  });
  if (existing) {
    console.log(JSON.stringify({ existing: existing.id, name: existing.name }));
  } else {
    const season = await db.season.findFirstOrThrow({ where: { startsAt: { lte: startsAt }, endsAt: { gte: endsAt } } });
    const club = await db.club.findUniqueOrThrow({ where: { id: "1a8f2f9c-eb5f-422f-9087-338073b55aac" } });
    const federation = await db.federation.findFirstOrThrow({ where: { code: "CAT" } });
    const result = await db.competition.create({ data: {
      name, type: "tournament", status: "draft", seasonId: season.id, hostClubId: club.id,
      organizerFederationId: federation.id, startsAt, endsAt, bestOfSets: 5,
      rankingCode: "none", rankingScope: "none",
      description: "Calendari FCEiR 2026: 11 i 12 de desembre, Club Tennis Sabadell. Campionat per equips d'esquaix, masculi i femeni. S'exclou la modalitat Squash 57. Entrada de calendari pendent de configurar equips, categories i format; sense inscripcions ni resultats. El calendari no indica puntuacio de ranquing ni data limit d'inscripcio."
    } });
    console.log(JSON.stringify({ created: result.id, name, season: season.name, club: club.name }));
  }
} finally {
  await db.$disconnect();
}
