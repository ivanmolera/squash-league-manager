import { PrismaClient } from "@prisma/client";
import { randomInt } from "node:crypto";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const db = new PrismaClient();
const id = "87c52414-cd2d-4c0c-a485-2e4d5e5a7e12";
const apply = process.argv.includes("--apply");
const start = new Date("2026-12-11T08:00:00Z");
const end = new Date("2026-12-12T20:00:00Z");
const name = p => `${p.firstName} ${p.lastName}`.trim();
const shuffle = list => {
  const items = [...list];
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
};

try {
  const before = await db.competition.findUniqueOrThrow({
    where: { id },
    include: {
      categories: { include: { category: true, registrations: true, seeds: true, drawEntries: true } },
      participants: true, matches: { include: { sets: true } },
      hostClub: { select: { name: true, availableCourts: true } }
    }
  });
  assert.equal(before.name, "Trofeu SquashFlow Barcelona 2026");
  assert.match(before.description, /fake|aleatoris/);
  assert.equal(before.categories.length, 1);
  const category = before.categories[0];
  assert.equal(category.category.name, "Segunda");
  const season = await db.season.findFirstOrThrow({ where: { startsAt: { lte: start }, endsAt: { gte: end } } });
  const ranking = await db.ranking.findUniqueOrThrow({ where: { code: "CAT" } });
  const federation = await db.federation.findFirstOrThrow({ where: { code: "CAT" } });
  const candidates = await db.player.findMany({
    where: {
      active: true, isSportsProfile: true, mergedIntoPlayerId: null,
      rankingCategories: { none: { rankingId: ranking.id, seasonId: season.id, validTo: null, isLevelCategory: true, categoryId: { not: category.categoryId } } }
    },
    select: {
      id: true, firstName: true, lastName: true,
      memberships: { where: { fromDate: { lte: start }, OR: [{ toDate: null }, { toDate: { gte: start } }] },
        orderBy: { fromDate: "desc" }, take: 1, select: { clubId: true, clubNameAtThatTime: true } }
    }
  });
  assert.ok(candidates.length >= 32, "Not enough eligible players");
  const players = shuffle(candidates).slice(0, 32);
  const snapshots = await db.individualRankingSnapshot.findMany({ where: { competitionId: id } });
  console.log(JSON.stringify({ tournament: before.name, eligiblePlayers: candidates.length, participants: 32, season: season.name, ranking: ranking.code, host: before.hostClub, oldMatches: before.matches.length, mode: apply ? "apply" : "dry-run" }));
  if (!apply) process.exitCode = 0;
  else {
    const backup = `/private/tmp/squashflow-tournament-${id}-${Date.now()}.json`;
    await writeFile(backup, JSON.stringify({ competition: before, snapshots }, null, 2), { flag: "wx", mode: 0o600 });
    const matches = [];
    // Two courts, 45-minute slots; later rounds start after all previous rounds.
    const roundStarts = ["2026-12-11T08:00:00Z", "2026-12-11T15:00:00Z", "2026-12-12T08:00:00Z", "2026-12-12T11:00:00Z", "2026-12-12T15:00:00Z"];
    const courtCount = Math.max(1, Math.min(2, before.hostClub.availableCourts));
    const makeMatch = (home, away, round, position, type = "tournament_knockout") => {
      const winnerHome = Boolean(randomInt(2));
      const loserWins = randomInt(3);
      const sequence = shuffle([...Array(2).fill(winnerHome), ...Array(loserWins).fill(!winnerHome)]).concat(winnerHome);
      const sets = sequence.map((homeWins, i) => {
        const close = randomInt(5) === 0;
        const losing = close ? 10 + randomInt(5) : randomInt(10);
        const winning = close ? losing + 2 : 11;
        return { setNumber: i + 1, homePoints: homeWins ? winning : losing, awayPoints: homeWins ? losing : winning };
      });
      assert.equal(sets.filter(s => winnerHome ? s.homePoints > s.awayPoints : s.awayPoints > s.homePoints).length, 3);
      const scheduledAt = new Date(Date.parse(roundStarts[round - 1]) + Math.floor((position - 1) / courtCount) * 45 * 60_000);
      const hc = home.memberships[0], ac = away.memberships[0];
      matches.push({
        seasonId: season.id, competitionId: id, competitionCategoryId: category.id,
        matchType: type, status: "played", roundNumber: round, bracketPosition: position,
        scheduledAt, playedAt: new Date(+scheduledAt + 40 * 60_000), venueClubId: before.hostClubId,
        court: String((position - 1) % courtCount + 1),
        homePlayerId: home.id, awayPlayerId: away.id, winnerPlayerId: winnerHome ? home.id : away.id,
        homePlayerNameAtMatchTime: name(home), awayPlayerNameAtMatchTime: name(away),
        homeClubIdAtMatchTime: hc?.clubId, awayClubIdAtMatchTime: ac?.clubId,
        homeClubNameAtMatchTime: hc?.clubNameAtThatTime, awayClubNameAtMatchTime: ac?.clubNameAtThatTime,
        sets: { create: sets }
      });
      return { winner: winnerHome ? home : away, loser: winnerHome ? away : home };
    };
    let remaining = players, semiLosers = [];
    for (let round = 1; round <= 5; round++) {
      const winners = [];
      for (let i = 0; i < remaining.length; i += 2) {
        const result = makeMatch(remaining[i], remaining[i + 1], round, i / 2 + 1);
        winners.push(result.winner);
        if (round === 4) semiLosers.push(result.loser);
      }
      remaining = winners;
    }
    makeMatch(semiLosers[0], semiLosers[1], 5, 2, "tournament_third_place");
    assert.equal(matches.length, 32);
    assert.ok(matches.every(m => m.scheduledAt >= start && m.playedAt <= end));
    await db.$transaction(async tx => {
      const current = await tx.competition.findUniqueOrThrow({ where: { id } });
      assert.equal(+current.updatedAt, +before.updatedAt, "Tournament changed since backup");
      await tx.match.deleteMany({ where: { competitionId: id } });
      await tx.individualRankingSnapshot.deleteMany({ where: { competitionId: id } });
      await tx.competitionParticipant.deleteMany({ where: { competitionId: id } });
      await tx.tournamentRegistration.deleteMany({ where: { competitionCategoryId: category.id } });
      await tx.tournamentSeed.deleteMany({ where: { competitionCategoryId: category.id } });
      await tx.tournamentDrawEntry.deleteMany({ where: { competitionCategoryId: category.id } });
      await tx.competition.update({ where: { id }, data: {
        seasonId: season.id, startsAt: start, endsAt: end, registrationDeadline: new Date("2026-12-10T22:59:00Z"),
        bestOfSets: 5, rankingCode: "CAT", rankingScope: "autonomic", rankingId: ranking.id,
        organizerFederationId: federation.id, status: "closed",
        description: "Torneig fake completat amb 32 jugadors i resultats aleatoris, al millor de 5 sets. Puntuable per al ranquing catal\u00e0 de Segona."
      } });
      for (const [i, p] of players.entries()) {
        await tx.competitionParticipant.create({ data: { competitionId: id, competitionCategoryId: category.id, playerId: p.id } });
        await tx.tournamentRegistration.create({ data: {
          competitionCategoryId: category.id, playerId: p.id, playerNameAtRegistration: name(p),
          clubIdAtRegistration: p.memberships[0]?.clubId, clubNameAtRegistration: p.memberships[0]?.clubNameAtThatTime, status: "accepted"
        } });
        await tx.tournamentDrawEntry.create({ data: {
          competitionCategoryId: category.id, bracketType: "main", playerId: p.id, playerNameAtTime: name(p), bracketPosition: i + 1, isBye: false
        } });
      }
      for (const data of matches) await tx.match.create({ data });
      assert.equal(await tx.competitionParticipant.count({ where: { competitionId: id } }), 32);
      assert.equal(await tx.match.count({ where: { competitionId: id } }), 32);
    }, { timeout: 60000 });
    console.log(JSON.stringify({ updated: id, backup, champion: name(remaining[0]), matches: matches.length }));
  }
} finally {
  await db.$disconnect();
}
