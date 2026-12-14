import { PrismaClient } from "@prisma/client";
import { randomInt } from "node:crypto";
import assert from "node:assert/strict";

const db = new PrismaClient();
const name = "FAKE - Open SquashFlow Febrer 2027";
const startsAt = new Date("2027-02-13T08:00:00Z");
const endsAt = new Date("2027-02-14T20:00:00Z");
const fullName = p => `${p.firstName} ${p.lastName}`.trim();
try {
  const existing = await db.competition.findFirst({ where: { name, type: "tournament" } });
  if (existing) {
    console.log(JSON.stringify({ existing: existing.id }));
  } else {
    const season = await db.season.findFirstOrThrow({ where: { startsAt: { lte: startsAt }, endsAt: { gte: endsAt } } });
    const club = await db.club.findUniqueOrThrow({ where: { id: "b485f0da-5018-4685-8de8-b097c63a5376" } });
    const category = await db.category.findUniqueOrThrow({ where: { id: "88979e17-a6fd-46aa-89fe-60cbb8e7d49d" } });
    const candidates = await db.player.findMany({ where: { active: true, isSportsProfile: true, mergedIntoPlayerId: null }, select: { id: true, firstName: true, lastName: true } });
    assert.ok(candidates.length >= 32);
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const players = candidates.slice(0, 32);
    const result = await db.$transaction(async tx => {
      const competition = await tx.competition.create({ data: {
        name, type: "tournament", status: "draft", seasonId: season.id, hostClubId: club.id,
        startsAt, endsAt, bestOfSets: 5, rankingCode: "none", rankingScope: "none",
        description: "Torneig FAKE de demostracio. 32 jugadors seleccionats aleatoriament, sense inscripcio real. Quadre al millor de 5 sets, sense resultats ni punts de ranquing. Les dates i els horaris son de prova."
      } });
      const draw = await tx.competitionCategory.create({ data: { competitionId: competition.id, categoryId: category.id, displayName: "Open", format: "knockout" } });
      for (const [i, player] of players.entries()) {
        await tx.competitionParticipant.create({ data: { competitionId: competition.id, competitionCategoryId: draw.id, playerId: player.id } });
        await tx.tournamentRegistration.create({ data: { competitionCategoryId: draw.id, playerId: player.id, playerNameAtRegistration: fullName(player), status: "accepted" } });
        await tx.tournamentDrawEntry.create({ data: { competitionCategoryId: draw.id, bracketType: "main", playerId: player.id, playerNameAtTime: fullName(player), bracketPosition: i + 1, isBye: false } });
      }
      const roundStarts = ["2027-02-13T08:00:00Z", "2027-02-13T14:00:00Z", "2027-02-14T08:00:00Z", "2027-02-14T11:00:00Z", "2027-02-14T15:00:00Z"];
      for (let round = 1; round <= 5; round++) {
        for (let i = 0; i < 32 / 2 ** round; i++) {
          const home = round === 1 ? players[i * 2] : null;
          const away = round === 1 ? players[i * 2 + 1] : null;
          await tx.match.create({ data: {
            seasonId: season.id, competitionId: competition.id, competitionCategoryId: draw.id,
            matchType: "tournament_knockout", status: "scheduled", roundNumber: round, bracketPosition: i + 1,
            scheduledAt: new Date(Date.parse(roundStarts[round - 1]) + Math.floor(i / 4) * 45 * 60_000),
            venueClubId: club.id, court: String(i % 4 + 1),
            homePlayerId: home?.id, awayPlayerId: away?.id,
            homePlayerNameAtMatchTime: home ? fullName(home) : null,
            awayPlayerNameAtMatchTime: away ? fullName(away) : null
          } });
        }
      }
      assert.equal(await tx.match.count({ where: { competitionId: competition.id } }), 31);
      assert.equal(await tx.competitionParticipant.count({ where: { competitionId: competition.id } }), 32);
      return competition;
    }, { timeout: 60000 });
    console.log(JSON.stringify({ created: result.id, name, startsAt, endsAt, players: 32, matches: 31, season: season.name }));
  }
} finally {
  await db.$disconnect();
}
