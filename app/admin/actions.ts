"use server";

import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getCurrentUser, isManagerFor } from "@/src/lib/auth";
import { maxTournamentSeedCount } from "@/src/lib/competition-rules";
import {
  addDaysToCourtDateKey,
  courtDateKey,
  courtLocalDateTimeToUtc,
  courtSlotEnd,
  isBookableCourtSlot
} from "@/src/lib/court-booking-time";
import { featureKeys, isFeatureAvailable, isFeatureEnabled } from "@/src/lib/features";
import { syncClubManagerAccount, syncFederationManagerAccount } from "@/src/lib/manager-access";
import { parseManagerSelection } from "@/src/lib/manager-selection";
import { activeClubWhere, activePlayerWhere, catalunyaCatalogueWhere } from "@/src/lib/entity-activity";
import { bookingCourts, censusCourtFields, courtLabel } from "@/src/lib/court-catalogue";
import { getBookingPlayer } from "@/src/lib/booking-player";
import { clubGeocodingQuery, geocodeClubAddress } from "@/src/lib/geocoding";
import { getDictionary } from "@/src/lib/i18n";
import { appBaseUrl, sendTransactionalEmail } from "@/src/lib/email";
import { sendBookingTicketEmail } from "@/src/lib/booking-ticket";
import { assertPlayerEligibleForCompetitionCategory } from "@/src/lib/player-eligibility";
import { prisma } from "@/src/lib/prisma";
import { ownsPlayerContact, privateContactUpdate } from "@/src/lib/contact-privacy";
import { rankingCodeValues, rankingScopeForCode } from "@/src/lib/ranking-codes";
import { federationCodeForTournamentRanking, leagueRankingCode } from "@/src/lib/competition-ranking-policy";
import { assertSelectableRankingCode } from "@/src/lib/active-ranking-codes";
import { generateRoundRobin, nextPowerOfTwo, shuffle } from "@/src/lib/schedule";
import { getTournamentRankingRows } from "@/src/lib/tournament-rankings";
import { tournamentSeasonForDate } from "@/src/lib/tournament-season";

const playerSchema = z.object({
  playerId: z.string().uuid().optional().or(z.literal("")),
  firstName: z.string().min(2),
  lastName: z.string().min(2),
  email: z.string().email().optional().or(z.literal("")),
  phone: z.string().optional(),
  preferredLocale: z.enum(["ca", "es", "en"]).default("es"),
  gender: z.enum(["male", "female", "other", "not_specified"]),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  dominantHand: z.enum(["right", "left", "ambidextrous", "not_specified"]),
  heightCm: z.coerce.number().int().min(90).max(240).optional().or(z.literal("")),
  weightKg: z.coerce.number().min(20).max(250).optional().or(z.literal("")),
  racketBrand: z.string().optional(),
  showPhysicalPublic: z.coerce.boolean().default(false),
  clubId: z.string().uuid().optional().or(z.literal("")),
  profilePhotoUrl: z.string().optional(),
  receivesMatchCommunications: z.coerce.boolean().default(false)
});

const skillQuestionnaireSchema = z.object({
  playerId: z.string().uuid(),
  weeklyFrequency: z.enum(["rarely", "one", "two_three", "four_plus"]),
  squashExperience: z.enum(["none", "less_one", "one_three", "three_plus"]),
  competitionExperience: z.enum(["none", "social", "club", "federated"]),
  technicalConfidence: z.enum(["basic", "drive_backhand", "boast_drop", "advanced"]),
  tacticalKnowledge: z.enum(["none", "rules", "patterns", "philadelphia"])
});

const playerIdSchema = z.object({
  playerId: z.string().uuid()
});

const playerPasswordSchema = z.object({
  playerId: z.string().uuid(),
  currentPassword: z.string().optional(),
  newPassword: z.string().min(8, "La nueva contraseña debe tener al menos 8 caracteres."),
  confirmPassword: z.string().min(8)
}).refine((value) => value.newPassword === value.confirmPassword, {
  message: "Las contraseñas no coinciden.",
  path: ["confirmPassword"]
});

const userOperationalRoleSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(["player", "manager", "manager_fed"])
});

const federationManagerSchema = z.object({
  federationId: z.string().uuid(),
  managerSelection: z.string()
});

const entityActivitySchema = z.object({
  entityType: z.enum(["player", "club", "federation"]),
  entityId: z.string().uuid(),
  active: z.enum(["true", "false"])
});

const userSuspensionSchema = z.object({
  userId: z.string().uuid(),
  action: z.enum(["suspend", "reactivate"]),
  reason: z.string().max(500).optional()
});

const playerLinkRequestSchema = z.object({
  requestId: z.string().uuid(),
  action: z.enum(["approve", "reject"])
});

const playerMergeSchema = z.object({
  primaryPlayerId: z.string().uuid(),
  duplicatePlayerId: z.string().uuid()
});

const clubJoinRequestSchema = z.object({
  playerId: z.string().uuid(),
  clubId: z.string().uuid()
});

const clubJoinReviewSchema = z.object({
  requestId: z.string().uuid(),
  action: z.enum(["accept", "reject"])
});

const clubSchema = z.object({
  clubId: z.string().uuid().optional().or(z.literal("")),
  name: z.string().min(3),
  city: z.string().optional(),
  province: z.string().optional(),
  address: z.string().optional(),
  postalCode: z.string().max(16).optional(),
  availableCourts: z.coerce.number().int().min(0).max(99).default(0),
  phone: z.string().optional(),
  managesCourtBookings: z.coerce.boolean().default(false),
  publicCourtAccess: z.coerce.boolean().default(true),
  closedDays: z.string().optional(),
  websiteUrl: z.string().url().optional().or(z.literal("")),
  managerSelection: z.string(),
  federationId: z.string().uuid().optional().or(z.literal(""))
});

const competitionSchema = z.object({
  competitionId: z.string().uuid().optional().or(z.literal("")),
  name: z.string().min(3),
  description: z.string().optional(),
  type: z.enum(["individual_league", "team_league"]),
  rankingCode: z.enum(rankingCodeValues).default("none"),
  bestOfSets: z.coerce.number().int().refine((value) => value === 3 || value === 5),
  registrationDeadline: z.string().min(10),
  startsAt: z.string().min(10),
  matchFrequency: z.enum(["weekly", "biweekly"]).default("biweekly"),
  preferredMatchWeekday: z.coerce.number().int().min(1).max(7).optional().or(z.literal("")),
  hostClubId: z.string().uuid().optional().or(z.literal("")),
  participantIds: z.array(z.string().uuid()).default([])
});

const tournamentSchema = z.object({
  competitionId: z.string().uuid().optional().or(z.literal("")),
  name: z.string().min(3),
  description: z.string().optional(),
  posterUrl: z.string().optional(),
  hostClubId: z.string().uuid(),
  refereeName: z.string().optional(),
  rankingCode: z.enum(rankingCodeValues).default("none"),
  bestOfSets: z.coerce.number().int().refine((value) => value === 3 || value === 5),
  registrationDeadline: z.string().min(10),
  startsAt: z.string().min(10),
  endsAt: z.string().min(10),
  categoryIds: z.array(z.string().uuid()).default([]),
  participantIds: z.array(z.string().uuid()).default([]),
  seedPlayerIds: z.array(z.string().uuid()).default([]),
  seedEntries: z.array(z.string()).default([])
});

const teamSchema = z.object({
  teamId: z.string().uuid(),
  name: z.string().min(3),
  showRosterPublic: z.coerce.boolean().default(false)
});

const matchResultSchema = z.object({
  matchId: z.string().uuid()
});

const removeClubPlayerSchema = z.object({
  membershipId: z.string().uuid(),
  clubId: z.string().uuid()
});

const tournamentRegistrationSchema = z.object({
  competitionCategoryId: z.string().uuid(),
  playerId: z.string().uuid().optional()
});

const tournamentSeedsSchema = z.object({
  competitionCategoryId: z.string().uuid(),
  seedPlayerIds: z.array(z.string().uuid()).default([])
});

const featureSettingsSchema = z.object({
  enabledFeatures: z.array(z.enum(featureKeys)).default([])
});

const courtReservationSchema = z.object({
  clubId: z.string().uuid(),
  courtNumber: z.coerce.number().int().min(1).max(99),
  startsAt: z.string().datetime()
});

const matchProposalSchema = courtReservationSchema.extend({
  type: z.enum(["friendly", "competitive"]).default("friendly"),
  confirmOverlap: z.coerce.boolean().default(false)
});

const matchProposalIdSchema = z.object({
  proposalId: z.string().uuid(),
  clubId: z.string().uuid()
});

const matchProposalScoreOptions = ["3-0", "3-1", "3-2", "2-3", "1-3", "0-3"] as const;

const completeMatchProposalSchema = matchProposalIdSchema.extend({
  matchScore: z.enum(matchProposalScoreOptions)
});

const cancelCourtReservationSchema = z.object({
  reservationId: z.string().uuid(),
  clubId: z.string().uuid()
});

class CourtBookingNotice extends Error {
  constructor(readonly notice: "limit" | "overlap", message: string) {
    super(message);
  }
}

function textValue(value: unknown) {
  return value?.toString().trim() || undefined;
}

function returnToListPath(value: unknown) {
  const path = textValue(value);
  return path === "/admin/players" ||
    path === "/admin/clubs" ||
    path === "/admin/leagues" ||
    path === "/manager/tournaments"
    ? path
    : null;
}

function federationAllowsRanking(federationCode: string | null | undefined, federationRankingCode: string | null | undefined, rankingCode: string) {
  if (rankingCode === "none") return true;
  if (federationCode === "RFES" && (rankingCode === "RFES" || rankingCode === "PSA")) return true;
  return federationRankingCode === rankingCode;
}

function toArray(formData: FormData, key: string) {
  return formData.getAll(key).map(String).filter(Boolean);
}

function hasRole(user: Awaited<ReturnType<typeof getCurrentUser>>, role: "admin" | "manager_fed" | "manager" | "player") {
  return Boolean(user?.roles.some((assignment) => assignment.role === role));
}

function clubJoinRequestEmailHtml({
  title,
  text,
  cta,
  url
}: {
  title: string;
  text: string;
  cta: string;
  url: string;
}) {
  return `
    <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;max-width:560px">
      <h1 style="font-size:24px;margin:0 0 16px">SquashFlow</h1>
      <p style="font-size:16px;margin:0 0 18px">${title}</p>
      <p style="font-size:15px;margin:0 0 22px">${text}</p>
      <p style="margin:0 0 24px">
        <a href="${url}" style="background:#0f766e;border-radius:6px;color:#fff;display:inline-block;font-weight:700;padding:12px 18px;text-decoration:none">${cta}</a>
      </p>
      <p style="color:#64748b;font-size:13px;margin:0">${url}</p>
    </div>
  `;
}

function clampSkillLevel(value: number) {
  return Math.max(0, Math.min(7, Math.round(value * 100) / 100));
}

function expectedScore(playerLevel: number, opponentLevel: number) {
  return 1 / (1 + 10 ** ((opponentLevel - playerLevel) / 2));
}

function skillKFactor(reliability: number) {
  return Math.max(0.05, 0.45 / Math.sqrt(Math.max(1, reliability + 1)));
}

function nextSkillLevel(playerLevel: number, opponentLevel: number, reliability: number, actualScore: 0 | 1) {
  const expected = expectedScore(playerLevel, opponentLevel);
  const delta = skillKFactor(reliability) * (actualScore - expected);
  return clampSkillLevel(playerLevel + delta);
}

function initialSkillLevelFromQuestionnaire(value: z.infer<typeof skillQuestionnaireSchema>) {
  const weeklyFrequency = { rarely: 0, one: 1, two_three: 2, four_plus: 3 }[value.weeklyFrequency];
  const squashExperience = { none: 0, less_one: 1, one_three: 2, three_plus: 3 }[value.squashExperience];
  const competitionExperience = { none: 0, social: 1, club: 2, federated: 3 }[value.competitionExperience];
  const technicalConfidence = { basic: 0, drive_backhand: 1, boast_drop: 2, advanced: 3 }[value.technicalConfidence];
  const tacticalKnowledge = { none: 0, rules: 1, patterns: 2, philadelphia: 3 }[value.tacticalKnowledge];
  const score = weeklyFrequency + squashExperience + competitionExperience + technicalConfidence + tacticalKnowledge;
  return clampSkillLevel(2 + (score / 15) * 2);
}

function assertCompetitiveSkillIsDefined(players: Array<{ skillLevelConfirmed: boolean }>) {
  if (players.some((player) => !player.skillLevelConfirmed)) {
    throw new Error("Para jugar partidos competitivos ambos jugadores deben completar primero el cuestionario de nivel.");
  }
}

function assertCompetitiveLevelsAreBalanced(leftLevel: number, rightLevel: number) {
  if (Math.abs(leftLevel - rightLevel) > 2) {
    throw new Error("La diferencia de nivel entre jugadores es demasiado grande para un partido competitivo.");
  }
}

function canPlayerUseClubCourts({
  publicCourtAccess,
  player,
  clubId
}: {
  publicCourtAccess: boolean;
  player: { memberships: Array<{ clubId: string }> } | null;
  clubId: string;
}) {
  return publicCourtAccess || Boolean(player?.memberships.some((membership) => membership.clubId === clubId));
}

async function assertCourtBookingAllowed({
  currentUserId,
  club,
  startsAt,
  allowOverlap = false
}: {
  currentUserId: string;
  club: { id: string; publicCourtAccess: boolean };
  startsAt: Date;
  allowOverlap?: boolean;
}) {
  const player = await getBookingPlayer(currentUserId);
  if (!player?.active) {
    throw new Error("La ficha de jugador no está activa para nuevas reservas.");
  }
  if (!canPlayerUseClubCourts({ publicCourtAccess: club.publicCourtAccess, player, clubId: club.id })) {
    throw new Error("Solo los jugadores abonados a este club pueden reservar sus pistas.");
  }

  const endsAt = courtSlotEnd(startsAt);
  const overlappingUserReservation = await prisma.courtReservation.findFirst({
    where: {
      userId: currentUserId,
      status: "active",
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt }
    },
    select: { id: true }
  });

  if (overlappingUserReservation && !allowOverlap) {
    throw new CourtBookingNotice("overlap", "Ya tienes otra reserva en esa misma franja horaria.");
  }

  const sameDayStart = courtLocalDateTimeToUtc(courtDateKey(startsAt));
  const sameDayEnd = courtLocalDateTimeToUtc(addDaysToCourtDateKey(courtDateKey(startsAt), 1));
  const sameDayReservations = await prisma.courtReservation.count({
    where: {
      userId: currentUserId,
      status: "active",
      startsAt: { gte: sameDayStart, lt: sameDayEnd }
    }
  });

  if (sameDayReservations >= 3) {
    throw new CourtBookingNotice("limit", "Puedes reservar un máximo de 3 partidas por día.");
  }

  return player;
}

function courtBookingNoticeUrl(clubId: string, startsAt: Date, notice: "limit" | "overlap") {
  return `/clubs/${clubId}?bookingDate=${courtDateKey(startsAt)}&bookingNotice=${notice}#reservas`;
}

async function assertCourtSlotAvailable({
  clubId,
  startsAt,
  courtNumber
}: {
  clubId: string;
  startsAt: Date;
  courtNumber: number;
}) {
  const slotDay = new Date(`${courtDateKey(startsAt)}T00:00:00.000Z`);
  const closedDay = await prisma.courtClosedDay.findUnique({
    where: {
      clubId_closedOn: {
        clubId,
        closedOn: slotDay
      }
    },
    select: { id: true }
  });

  if (closedDay) {
    throw new Error("El club está cerrado en la fecha seleccionada.");
  }

  const endsAt = courtSlotEnd(startsAt);
  const overlapping = await prisma.courtReservation.findFirst({
    where: {
      clubId,
      courtNumber,
      status: "active",
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt }
    },
    select: { id: true }
  });

  if (overlapping) {
    throw new Error("La pista ya está reservada en esta franja.");
  }
}

function parseClosedDays(value?: string) {
  return [...new Set((value ?? "")
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean)
    .filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item)))];
}

function genericProfileVariant(gender: "male" | "female" | "other" | "not_specified") {
  if (gender === "male" || gender === "female") return gender;
  return "neutral";
}

function parseOptionalBirthDate(value: string | undefined) {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

async function syncOpenPlayerNameSnapshots(playerId: string, displayName: string) {
  const rosters = await prisma.teamRoster.findMany({
    where: { playerId },
    select: { teamId: true }
  });

  await prisma.$transaction([
    prisma.$executeRaw`
      UPDATE team_rosters tr
      SET player_name_at_that_time = ${displayName},
          updated_at = now()
      FROM seasons s
      WHERE tr.season_id = s.id
        AND s.status <> 'closed'
        AND tr.player_id = ${playerId}::uuid
    `,
    prisma.$executeRaw`
      UPDATE matches m
      SET home_player_name_at_match_time = ${displayName},
          updated_at = now()
      FROM seasons s
      WHERE m.season_id = s.id
        AND s.status <> 'closed'
        AND m.home_player_id = ${playerId}::uuid
    `,
    prisma.$executeRaw`
      UPDATE matches m
      SET away_player_name_at_match_time = ${displayName},
          updated_at = now()
      FROM seasons s
      WHERE m.season_id = s.id
        AND s.status <> 'closed'
        AND m.away_player_id = ${playerId}::uuid
    `,
    prisma.$executeRaw`
      UPDATE tournament_registrations tr
      SET player_name_at_registration = ${displayName},
          updated_at = now()
      FROM competition_categories cc
      JOIN competitions c ON c.id = cc.competition_id
      JOIN seasons s ON s.id = c.season_id
      WHERE tr.competition_category_id = cc.id
        AND s.status <> 'closed'
        AND tr.player_id = ${playerId}::uuid
    `,
    prisma.$executeRaw`
      UPDATE tournament_seeds ts
      SET player_name_at_time = ${displayName}
      FROM competition_categories cc
      JOIN competitions c ON c.id = cc.competition_id
      JOIN seasons s ON s.id = c.season_id
      WHERE ts.competition_category_id = cc.id
        AND s.status <> 'closed'
        AND ts.player_id = ${playerId}::uuid
    `,
    prisma.$executeRaw`
      UPDATE tournament_draw_entries tde
      SET player_name_at_time = ${displayName}
      FROM competition_categories cc
      JOIN competitions c ON c.id = cc.competition_id
      JOIN seasons s ON s.id = c.season_id
      WHERE tde.competition_category_id = cc.id
        AND s.status <> 'closed'
        AND tde.player_id = ${playerId}::uuid
    `
  ]);

  return [...new Set(rosters.map((roster) => roster.teamId))];
}

function hasClubLocationChanged(
  currentClub: { address: string | null; city: string | null; province: string | null; postalCode: string | null; latitude: number | null; longitude: number | null } | null,
  nextClub: { address?: string | null; city?: string | null; province?: string | null; postalCode?: string | null }
) {
  if (!currentClub) return true;
  if (currentClub.latitude === null || currentClub.longitude === null) return true;

  return ["address", "city", "province", "postalCode"].some((field) => {
    const key = field as keyof typeof nextClub;
    const currentValue = currentClub[key]?.trim() ?? "";
    const nextValue = nextClub[key]?.trim() ?? "";
    return currentValue !== nextValue;
  });
}

async function readProfilePhoto(formData: FormData) {
  return readUploadedImage(formData, "profilePhoto", "La foto", 1_500_000, "1,5 MB");
}

async function readClubLogo(formData: FormData) {
  return readUploadedImage(formData, "clubLogo", "El escudo", 1_500_000, "1,5 MB");
}

async function readTournamentPoster(formData: FormData) {
  return readUploadedImage(formData, "poster", "El póster", 2_500_000, "2,5 MB");
}

async function readUploadedImage(formData: FormData, fieldName: string, label: string, maxSize: number, maxSizeLabel: string) {
  const file = formData.get(fieldName);
  if (!(file instanceof File) || file.size === 0) return undefined;

  if (!file.type.startsWith("image/")) {
    throw new Error(`${label} debe ser una imagen.`);
  }

  if (file.size > maxSize) {
    throw new Error(`${label} no puede superar ${maxSizeLabel}.`);
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  return `data:${file.type};base64,${bytes.toString("base64")}`;
}

async function requireUser() {
  const user = await getCurrentUser();

  if (!user) {
    throw new Error("Debes iniciar sesión para modificar datos.");
  }

  return user;
}

async function requireAdmin() {
  const user = await requireUser();

  if (!hasRole(user, "admin")) {
    throw new Error("Solo un usuario admin puede realizar esta accion.");
  }

  return user;
}

async function getDefaultSeason() {
  return prisma.season.upsert({
    where: { name: "2025/26" },
    update: {},
    create: {
      name: "2025/26",
      startsAt: new Date("2025-09-01"),
      endsAt: new Date("2026-06-30"),
      status: "active"
    }
  });
}

async function getMembershipSeason() {
  const today = new Date();
  const season = await prisma.season.findFirst({
    where: {
      status: "active",
      name: { contains: "/" },
      startsAt: { lte: today },
      endsAt: { gte: today }
    },
    orderBy: { startsAt: "desc" }
  });
  return season ?? getDefaultSeason();
}

async function getDefaultCategory() {
  const existing = await prisma.category.findFirst({
    where: { name: "Open", genderScope: "not_specified" }
  });

  if (existing) {
    return existing;
  }

  return prisma.category.create({
    data: {
      name: "Open",
      genderScope: "not_specified",
      sortOrder: 1
    }
  });
}

function parsePointValue(value: FormDataEntryValue | null) {
  const text = value?.toString();
  if (!text) return null;
  const number = Number(text);
  if (!Number.isInteger(number) || number < 0 || number > 60) {
    throw new Error("Selecciona puntuaciones de set válidas.");
  }
  return number;
}

function parseSetScores(formData: FormData, bestOfSets: number) {
  if (bestOfSets !== 3 && bestOfSets !== 5) {
    throw new Error("La competición debe ser al mejor de 3 o de 5 sets.");
  }

  const targetSets = bestOfSets === 3 ? 2 : 3;
  const sets = Array.from({ length: bestOfSets }, (_, index) => {
    const homePoints = parsePointValue(formData.get(`set${index + 1}HomePoints`));
    const awayPoints = parsePointValue(formData.get(`set${index + 1}AwayPoints`));

    if (homePoints === null && awayPoints === null) return null;
    if (homePoints === null || awayPoints === null) {
      throw new Error("Completa los dos valores de cada set jugado.");
    }

    const winnerPoints = Math.max(homePoints, awayPoints);
    const pointDiff = Math.abs(homePoints - awayPoints);

    if (homePoints === awayPoints || winnerPoints < 11 || pointDiff < 2) {
      throw new Error("Cada set debe ganarse con al menos 11 puntos y 2 puntos de diferencia.");
    }

    return { setNumber: index + 1, homePoints, awayPoints };
  }).filter((set): set is { setNumber: number; homePoints: number; awayPoints: number } => Boolean(set));

  if (sets.length < targetSets || sets.length > bestOfSets) {
    throw new Error(`Un partido al mejor de ${bestOfSets} debe tener entre ${targetSets} y ${bestOfSets} sets.`);
  }

  let homeSets = 0;
  let awaySets = 0;
  for (const [index, set] of sets.entries()) {
    if (set.homePoints > set.awayPoints) homeSets += 1;
    if (set.awayPoints > set.homePoints) awaySets += 1;

    const isFinalSet = index === sets.length - 1;
    if (!isFinalSet && (homeSets === targetSets || awaySets === targetSets)) {
      throw new Error("No se pueden añadir sets después de que un jugador haya ganado el partido.");
    }
  }

  if (homeSets !== targetSets && awaySets !== targetSets) {
    throw new Error(`El resultado debe dejar un ganador con ${targetSets} sets.`);
  }

  return { sets, homeSets, awaySets };
}

function scoreSummaryFromSets(homeSets: number, awaySets: number, sets: Array<{ homePoints: number; awayPoints: number }>) {
  const partials = sets.map((set) => `${set.homePoints}-${set.awayPoints}`).join(", ");
  return `${homeSets}-${awaySets}${partials ? ` (${partials})` : ""}`;
}

function seedPositionGroups(bracketSize: number) {
  const groups = [
    [0],
    [bracketSize - 1],
    [bracketSize / 2 - 1, bracketSize / 2],
    [bracketSize / 4 - 1, bracketSize - bracketSize / 4, bracketSize / 4, bracketSize - bracketSize / 4 - 1],
    [
      bracketSize / 8 - 1,
      bracketSize - bracketSize / 8,
      bracketSize / 2 - bracketSize / 8 - 1,
      bracketSize / 2 + bracketSize / 8,
      bracketSize / 8,
      bracketSize - bracketSize / 8 - 1,
      bracketSize / 2 - bracketSize / 8,
      bracketSize / 2 + bracketSize / 8 - 1
    ]
  ];

  return groups
    .map((group) => Array.from(new Set(group.filter((position) => Number.isInteger(position) && position >= 0 && position < bracketSize))))
    .filter((group) => group.length > 0);
}

function seededBracketPositions(bracketSize: number) {
  return seedPositionGroups(bracketSize).flat();
}

function seedPlacementPositions(bracketSize: number) {
  const groups = seedPositionGroups(bracketSize);
  return groups.flatMap((group, index) => index < 2 ? group : shuffle(group));
}

function legacySeededBracketPositions(bracketSize: number) {
  return [
    0,
    bracketSize - 1,
    bracketSize / 2 - 1,
    bracketSize / 2,
    bracketSize / 4 - 1,
    bracketSize - bracketSize / 4,
    bracketSize / 4,
    bracketSize - bracketSize / 4 - 1
  ].filter((position) => Number.isInteger(position) && position >= 0 && position < bracketSize);
}

function opponentPosition(position: number) {
  return position % 2 === 0 ? position + 1 : position - 1;
}

function buildSeededBracketEntries<T extends { id: string }>(players: T[], seeds: Array<{ playerId: string; index: number }>, bracketSize: number) {
  const entries = Array<T | null>(bracketSize).fill(null);
  const seedPositions = seedPlacementPositions(bracketSize);
  const reservedByes = new Set<number>();
  const seededPlayers = seeds
    .map((seed) => {
      const player = players.find((item) => item.id === seed.playerId);
      return player ? { seed, player } : null;
    })
    .filter(Boolean) as Array<{ seed: { playerId: string; index: number }; player: T }>;

  const placedSeedPositions: number[] = [];
  for (const { player } of seededPlayers) {
    const position = seedPositions.shift();
    if (position === undefined) break;
    entries[position] = player;
    placedSeedPositions.push(position);
  }

  let byeCount = Math.max(0, bracketSize - players.length);
  for (const position of placedSeedPositions) {
    if (byeCount === 0) break;
    const opponent = opponentPosition(position);
    if (opponent >= 0 && opponent < bracketSize && !entries[opponent] && !reservedByes.has(opponent)) {
      reservedByes.add(opponent);
      byeCount -= 1;
    }
  }

  const spreadPositions = legacySeededBracketPositions(bracketSize)
    .flatMap((position) => [opponentPosition(position), position])
    .filter((position) => position >= 0 && position < bracketSize);
  for (const position of spreadPositions) {
    if (byeCount === 0) break;
    if (!entries[position] && !reservedByes.has(position)) {
      reservedByes.add(position);
      byeCount -= 1;
    }
  }

  const placedPlayerIds = new Set(entries.filter((player): player is T => Boolean(player)).map((player) => player.id));
  const remaining = shuffle(players.filter((player) => !placedPlayerIds.has(player.id)));
  for (let index = 0; index < entries.length; index += 1) {
    if (!entries[index] && !reservedByes.has(index)) {
      entries[index] = remaining.shift() ?? null;
    }
  }

  return entries;
}

function tournamentMatchDate(startsAt: Date | null, matchType: string, roundNumber: number, bracketPosition: number) {
  const date = new Date(startsAt ?? new Date());
  const dayOffset = Math.max(0, roundNumber - 1) + (matchType === "tournament_consolation" ? 1 : 0);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(9 + ((bracketPosition - 1) % 6) * 2, 0, 0, 0);
  return date;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function leagueFrequencyDays(matchFrequency: "weekly" | "biweekly") {
  return matchFrequency === "weekly" ? 7 : 14;
}

function isoWeekday(date: Date) {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

function leagueRoundStart(startsAt: string, roundIndex: number, matchFrequency: "weekly" | "biweekly") {
  const date = new Date(startsAt);
  date.setDate(date.getDate() + roundIndex * leagueFrequencyDays(matchFrequency));
  date.setHours(0, 0, 0, 0);
  return date;
}

function leagueMatchDate(
  startsAt: string,
  roundIndex: number,
  matchIndex: number,
  matchFrequency: "weekly" | "biweekly",
  preferredMatchWeekday?: number | ""
) {
  const start = leagueRoundStart(startsAt, roundIndex, matchFrequency);
  const date = new Date(start);
  if (preferredMatchWeekday) {
    date.setDate(start.getDate() + ((preferredMatchWeekday - isoWeekday(start) + 7) % 7));
  } else {
    date.setDate(start.getDate() + (matchIndex % 7));
  }
  date.setHours(19, 0, 0, 0);
  return date;
}

function leagueMatchdayWindow(startsAt: string, roundIndex: number, matchFrequency: "weekly" | "biweekly") {
  const start = leagueRoundStart(startsAt, roundIndex, matchFrequency);
  const end = addDays(start, leagueFrequencyDays(matchFrequency) - 1);
  return { startsAt: start, endsAt: end };
}

function playerSide(match: {
  homePlayerId: string | null;
  awayPlayerId: string | null;
  homePlayerNameAtMatchTime: string | null;
  awayPlayerNameAtMatchTime: string | null;
}, playerId: string | null) {
  if (!playerId) return null;
  if (match.homePlayerId === playerId) {
    return { playerId, playerName: match.homePlayerNameAtMatchTime };
  }
  if (match.awayPlayerId === playerId) {
    return { playerId, playerName: match.awayPlayerNameAtMatchTime };
  }
  return null;
}

async function setTournamentMatchSide({
  competitionId,
  competitionCategoryId,
  matchType,
  roundNumber,
  bracketPosition,
  side,
  playerId,
  playerName
}: {
  competitionId: string;
  competitionCategoryId: string;
  matchType: "tournament_knockout" | "tournament_consolation" | "tournament_third_place";
  roundNumber: number;
  bracketPosition: number;
  side: "home" | "away";
  playerId: string;
  playerName: string | null;
}) {
  const existing = await prisma.match.findFirst({
    where: { competitionId, competitionCategoryId, matchType, roundNumber, bracketPosition },
    select: { id: true }
  });
  const sideData = side === "home"
    ? { homePlayerId: playerId, homePlayerNameAtMatchTime: playerName }
    : { awayPlayerId: playerId, awayPlayerNameAtMatchTime: playerName };

  if (existing) {
    await prisma.match.update({ where: { id: existing.id }, data: sideData });
    return;
  }

  const competition = await prisma.competition.findUniqueOrThrow({
    where: { id: competitionId },
    select: { seasonId: true, startsAt: true, hostClubId: true, hostClub: { select: { name: true } } }
  });

  await prisma.match.create({
    data: {
      seasonId: competition.seasonId,
      competitionId,
      competitionCategoryId,
      matchType,
      roundNumber,
      bracketPosition,
      scheduledAt: tournamentMatchDate(competition.startsAt, matchType, roundNumber, bracketPosition),
      status: "scheduled",
      venueClubId: competition.hostClubId,
      homeClubNameAtMatchTime: competition.hostClub?.name ?? null,
      ...sideData
    }
  });
}

async function advanceTournamentResult(matchId: string, winnerPlayerId: string | null) {
  const match = await prisma.match.findUniqueOrThrow({
    where: { id: matchId },
    select: {
      id: true,
      competitionId: true,
      competitionCategoryId: true,
      matchType: true,
      roundNumber: true,
      bracketPosition: true,
      homePlayerId: true,
      awayPlayerId: true,
      homePlayerNameAtMatchTime: true,
      awayPlayerNameAtMatchTime: true
    }
  });

  if (!winnerPlayerId || !match.roundNumber || !match.bracketPosition) return;
  if (match.matchType !== "tournament_knockout" && match.matchType !== "tournament_consolation") return;
  const progressionMatchType = match.matchType;

  const winner = playerSide(match, winnerPlayerId);
  const loserPlayerId = winnerPlayerId === match.homePlayerId ? match.awayPlayerId : match.homePlayerId;
  const loser = playerSide(match, loserPlayerId);
  if (!winner) return;

  const drawEntries = match.matchType === "tournament_knockout"
    ? await prisma.tournamentDrawEntry.findMany({
        where: { competitionCategoryId: match.competitionCategoryId, bracketType: "main" },
        select: { id: true }
      })
    : await prisma.tournamentDrawEntry.findMany({
        where: { competitionCategoryId: match.competitionCategoryId, bracketType: "consolation" },
        select: { id: true, playerId: true }
      });
  const bracketSize = drawEntries.length;
  const totalRounds = Math.ceil(Math.log2(Math.max(bracketSize, 2)));

  if (match.matchType === "tournament_knockout" && match.roundNumber === 1 && loser && bracketSize >= 8) {
    await prisma.tournamentDrawEntry.updateMany({
      where: {
        competitionCategoryId: match.competitionCategoryId,
        bracketType: "consolation",
        bracketPosition: match.bracketPosition
      },
      data: {
        playerId: loser.playerId,
        playerNameAtTime: loser.playerName,
        isBye: false
      }
    });

    const consolationPosition = match.bracketPosition;
    const siblingPosition = consolationPosition % 2 === 1 ? consolationPosition + 1 : consolationPosition - 1;
    const sibling = await prisma.tournamentDrawEntry.findFirst({
      where: {
        competitionCategoryId: match.competitionCategoryId,
        bracketType: "consolation",
        bracketPosition: siblingPosition,
        playerId: { not: null }
      }
    });

    if (sibling) {
      await setTournamentMatchSide({
        competitionId: match.competitionId,
        competitionCategoryId: match.competitionCategoryId,
        matchType: "tournament_consolation",
        roundNumber: 1,
        bracketPosition: Math.ceil(consolationPosition / 2),
        side: consolationPosition % 2 === 1 ? "home" : "away",
        playerId: loser.playerId,
        playerName: loser.playerName
      });
      await setTournamentMatchSide({
        competitionId: match.competitionId,
        competitionCategoryId: match.competitionCategoryId,
        matchType: "tournament_consolation",
        roundNumber: 1,
        bracketPosition: Math.ceil(consolationPosition / 2),
        side: siblingPosition % 2 === 1 ? "home" : "away",
        playerId: sibling.playerId!,
        playerName: sibling.playerNameAtTime
      });
    }
  }

  if (match.roundNumber < totalRounds) {
    await setTournamentMatchSide({
      competitionId: match.competitionId,
      competitionCategoryId: match.competitionCategoryId,
      matchType: progressionMatchType,
      roundNumber: match.roundNumber + 1,
      bracketPosition: Math.ceil(match.bracketPosition / 2),
      side: match.bracketPosition % 2 === 1 ? "home" : "away",
      playerId: winner.playerId,
      playerName: winner.playerName
    });
  }

  if (match.matchType === "tournament_knockout" && match.roundNumber === totalRounds - 1 && loser) {
    await setTournamentMatchSide({
      competitionId: match.competitionId,
      competitionCategoryId: match.competitionCategoryId,
      matchType: "tournament_third_place",
      roundNumber: totalRounds,
      bracketPosition: 1,
      side: match.bracketPosition % 2 === 1 ? "home" : "away",
      playerId: loser.playerId,
      playerName: loser.playerName
    });
  }
}

async function tournamentRankingScores(scope: "autonomic" | "state" | "psa", playerIds?: string[]) {
  const matches = await prisma.match.findMany({
    where: {
      status: "played",
      winnerPlayerId: { not: null },
      matchType: { in: ["tournament_knockout", "tournament_round_robin", "tournament_consolation", "tournament_third_place"] },
      competition: { rankingScope: scope },
      ...(playerIds?.length
        ? { OR: [{ homePlayerId: { in: playerIds } }, { awayPlayerId: { in: playerIds } }] }
        : {})
    },
    select: {
      homePlayerId: true,
      awayPlayerId: true,
      winnerPlayerId: true
    }
  });
  const scores = new Map<string, { points: number; played: number; won: number }>();
  const ensure = (playerId: string) => {
    const existing = scores.get(playerId) ?? { points: 0, played: 0, won: 0 };
    scores.set(playerId, existing);
    return existing;
  };

  for (const match of matches) {
    for (const playerId of [match.homePlayerId, match.awayPlayerId]) {
      if (!playerId || (playerIds?.length && !playerIds.includes(playerId))) continue;
      const score = ensure(playerId);
      score.played += 1;
      score.points += 2;
      if (match.winnerPlayerId === playerId) {
        score.won += 1;
        score.points += 10;
      }
    }
  }

  return scores;
}

async function saveTournamentSeeds(competitionCategoryId: string, playerIds: string[]) {
  const competitionCategory = await prisma.competitionCategory.findUniqueOrThrow({
    where: { id: competitionCategoryId },
    include: {
      competition: { select: { rankingCode: true } },
      participants: { include: { player: true } }
    }
  });
  const participantPlayers = competitionCategory.participants.flatMap((participant) => participant.player ? [participant.player] : []);
  const participantIds = new Set(participantPlayers.map((player) => player.id));
  const maxSeeds = maxTournamentSeedCount(competitionCategory.competition.rankingCode, participantIds.size);

  if (playerIds.length > maxSeeds) {
    throw new Error(`Selecciona como máximo ${maxSeeds} cabezas de serie por categoría.`);
  }

  const selectedIds = playerIds.filter((playerId, index) => participantIds.has(playerId) && playerIds.indexOf(playerId) === index).slice(0, maxSeeds);

  await prisma.$transaction([
    prisma.tournamentSeed.deleteMany({ where: { competitionCategoryId } }),
    ...(selectedIds.length
      ? [prisma.tournamentSeed.createMany({
          data: selectedIds.map((playerId, index) => {
            const player = participantPlayers.find((item) => item.id === playerId)!;
            return {
              competitionCategoryId,
              playerId,
              playerNameAtTime: `${player.firstName} ${player.lastName}`,
              seedNumber: index + 1,
              suggested: false
            };
          })
        })]
      : [])
  ]);

  revalidatePath(`/tournaments/${competitionCategory.competitionId}`);
  revalidatePath(`/tournaments/${competitionCategory.competitionId}/edit`);
}

async function canManageClub(userId: string, clubId?: string | null) {
  if (!clubId) {
    return false;
  }

  const club = await prisma.club.findFirst({
    where: { id: clubId, managerUserId: userId },
    select: { id: true }
  });

  return Boolean(club);
}

async function assertCanEditMatchResult(matchId: string, currentUser: Awaited<ReturnType<typeof getCurrentUser>>) {
  if (!currentUser) {
    throw new Error("Debes iniciar sesión para modificar resultados.");
  }

  if (hasRole(currentUser, "admin")) {
    return;
  }

  const match = await prisma.match.findUniqueOrThrow({
    where: { id: matchId }
  });
  const competition = await prisma.competition.findUniqueOrThrow({
    where: { id: match.competitionId }
  });
  const currentPlayer = await prisma.player.findUnique({
    where: { userId: currentUser.id },
    select: { id: true }
  });
  const isParticipant = Boolean(
    currentPlayer?.id &&
      (match.homePlayerId === currentPlayer.id || match.awayPlayerId === currentPlayer.id)
  );

  if (competition.type === "tournament") {
    if (await canManageClub(currentUser.id, competition.hostClubId)) {
      return;
    }
    throw new Error("Solo el manager del club organizador puede modificar resultados de torneo.");
  }

  const managesHomeClub = await canManageClub(currentUser.id, match.homeClubIdAtMatchTime);
  const managesAwayClub = await canManageClub(currentUser.id, match.awayClubIdAtMatchTime);

  if (isParticipant || managesHomeClub || managesAwayClub) {
    return;
  }

  throw new Error("No tienes permisos para modificar este resultado.");
}

async function assertCanEditTournament(competitionId: string, currentUser: Awaited<ReturnType<typeof getCurrentUser>>) {
  const competition = await prisma.competition.findUniqueOrThrow({
    where: { id: competitionId },
    include: { hostClub: true }
  });
  const isAdmin = hasRole(currentUser, "admin");
  if (!isAdmin && !isManagerFor(currentUser, competition.hostClub?.managerUserId)) {
    throw new Error("Solo el manager del club organizador o un admin puede modificar este torneo.");
  }
  return competition;
}

async function registerTournamentPlayer(competitionCategoryId: string, playerId: string, createdByUserId: string) {
  const competitionCategory = await prisma.competitionCategory.findUniqueOrThrow({
    where: { id: competitionCategoryId },
    include: { competition: true }
  });

  if (competitionCategory.competition.registrationDeadline && competitionCategory.competition.registrationDeadline < new Date()) {
    throw new Error("La inscripción ya está cerrada.");
  }

  if (competitionCategory.competition.hostClubId) {
    const hostActive = await prisma.club.count({
      where: { ...activeClubWhere, id: competitionCategory.competition.hostClubId }
    });
    if (!hostActive) throw new Error("El club organizador no está activo para nuevas inscripciones.");
  }

  const playerActive = await prisma.player.count({ where: { ...activePlayerWhere, id: playerId } });
  if (!playerActive) {
    throw new Error("El jugador no está activo para nuevas inscripciones.");
  }

  await assertPlayerEligibleForCompetitionCategory(competitionCategoryId, playerId);

  const player = await prisma.player.findUniqueOrThrow({
    where: { id: playerId },
    include: {
      memberships: {
        where: { toDate: null },
        include: { club: true },
        orderBy: { fromDate: "desc" },
        take: 1
      }
    }
  });
  const currentMembership = player.memberships[0];

  await prisma.$transaction([
    prisma.competitionParticipant.upsert({
      where: {
        competitionCategoryId_playerId: {
          competitionCategoryId,
          playerId
        }
      },
      update: {},
      create: {
        competitionId: competitionCategory.competitionId,
        competitionCategoryId,
        playerId,
        createdByUserId
      }
    }),
    prisma.tournamentRegistration.upsert({
      where: {
        competitionCategoryId_playerId: {
          competitionCategoryId,
          playerId
        }
      },
      update: {
        clubIdAtRegistration: currentMembership?.clubId ?? null,
        clubNameAtRegistration: currentMembership?.club.name ?? null,
        status: "accepted"
      },
      create: {
        competitionCategoryId,
        playerId,
        clubIdAtRegistration: currentMembership?.clubId ?? null,
        playerNameAtRegistration: `${player.firstName} ${player.lastName}`,
        clubNameAtRegistration: currentMembership?.club.name ?? null,
        status: "accepted"
      }
    })
  ]);

  revalidatePath(`/tournaments/${competitionCategory.competitionId}`);
  revalidatePath(`/tournaments/${competitionCategory.competitionId}/edit`);
}

export async function savePlayerAction(formData: FormData) {
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const returnTo = returnToListPath(formData.get("returnTo"));
  const uploadedProfilePhotoUrl = await readProfilePhoto(formData);
  const communicationsEnabled = await isFeatureEnabled("player_communications");
  const receivesCompetitionAlerts = formData.get("receivesCompetitionAlerts") === "on";
  const parsed = playerSchema.parse({
    playerId: textValue(formData.get("playerId")),
    firstName: textValue(formData.get("firstName")),
    lastName: textValue(formData.get("lastName")),
    email: textValue(formData.get("email"))?.toLowerCase(),
    phone: textValue(formData.get("phone")),
    preferredLocale: textValue(formData.get("preferredLocale")) ?? "es",
    gender: textValue(formData.get("gender")) ?? "not_specified",
    birthDate: textValue(formData.get("birthDate")) ?? "",
    dominantHand: textValue(formData.get("dominantHand")) ?? "not_specified",
    heightCm: textValue(formData.get("heightCm")) ?? "",
    weightKg: textValue(formData.get("weightKg")) ?? "",
    racketBrand: textValue(formData.get("racketBrand")),
    showPhysicalPublic: formData.get("showPhysicalPublic") === "on",
    receivesMatchCommunications: communicationsEnabled && formData.get("receivesMatchCommunications") === "on",
    clubId: textValue(formData.get("clubId")) ?? "",
    profilePhotoUrl: uploadedProfilePhotoUrl ?? textValue(formData.get("profilePhotoUrl"))
  });

  const creatingOwn = !parsed.playerId && (!isAdmin || formData.get("ownProfile") === "1");
  if (!isAdmin || creatingOwn) {
    if (!parsed.email) {
      throw new Error("La dirección de email es obligatoria para modificar tu perfil.");
    }

    const ownPlayer = await prisma.player.findUnique({
      where: { userId: currentUser.id }
    });

    if (parsed.playerId && ownPlayer?.id !== parsed.playerId) {
      throw new Error("Solo puedes modificar tu propio perfil.");
    }

    if (!parsed.playerId && ownPlayer) {
      throw new Error("Tu usuario ya tiene un perfil de jugador.");
    }
  }

  const displayName = `${parsed.firstName} ${parsed.lastName}`;
  const parsedEmail = parsed.email || null;
  const parsedBirthDate = parseOptionalBirthDate(parsed.birthDate);
  const existingPlayer = parsed.playerId
    ? await prisma.player.findUniqueOrThrow({ where: { id: parsed.playerId }, select: { userId: true } })
    : null;
  const own = creatingOwn || ownsPlayerContact(currentUser.id, existingPlayer?.userId);
  if (isAdmin && !existingPlayer && !creatingOwn && parsedEmail) {
    const accountWithEmail = await prisma.user.findUnique({ where: { email: parsedEmail }, select: { id: true } });
    if (accountWithEmail) redirect("/admin/players/new?error=duplicate_email");
  }
  const contactEmail = own ? currentUser.email : parsedEmail;
  const user = isAdmin && !creatingOwn
    ? null
    : await prisma.user.update({
        where: { id: currentUser.id },
        data: {
          displayName,
          phone: parsed.phone,
          preferredLocale: parsed.preferredLocale,
          ...(communicationsEnabled && currentUser.emailVerified ? { receivesCompetitionAlerts } : {})
        }
      });
  const linkedUserId = existingPlayer?.userId ?? user?.id ?? null;

  const player = parsed.playerId
    ? await prisma.player.update({
        where: { id: parsed.playerId },
        data: {
          userId: linkedUserId,
          firstName: parsed.firstName,
          lastName: parsed.lastName,
          ...privateContactUpdate(currentUser.id, existingPlayer!.userId, contactEmail, parsed.phone || null),
          gender: parsed.gender,
          birthDate: parsedBirthDate,
          dominantHand: parsed.dominantHand,
          heightCm: parsed.heightCm || null,
          weightKg: parsed.weightKg || null,
          racketBrand: parsed.racketBrand,
          profilePhotoUrl: parsed.profilePhotoUrl || null,
          genericProfileVariant: genericProfileVariant(parsed.gender),
          showContactPublic: false,
          showPhysicalPublic: parsed.showPhysicalPublic,
          ...(communicationsEnabled ? { receivesMatchCommunications: parsed.receivesMatchCommunications } : {})
        }
      })
    : await prisma.player.create({
        data: {
          userId: linkedUserId,
          firstName: parsed.firstName,
          lastName: parsed.lastName,
          contactEmail,
          contactPhone: parsed.phone || null,
          gender: parsed.gender,
          birthDate: parsedBirthDate,
          dominantHand: parsed.dominantHand,
          heightCm: parsed.heightCm || null,
          weightKg: parsed.weightKg || null,
          racketBrand: parsed.racketBrand,
          profilePhotoUrl: parsed.profilePhotoUrl || null,
          genericProfileVariant: genericProfileVariant(parsed.gender),
          showContactPublic: false,
          showPhysicalPublic: parsed.showPhysicalPublic,
          receivesMatchCommunications: parsed.receivesMatchCommunications
        }
      });

  if (isAdmin && player.userId) {
    await prisma.user.update({
      where: { id: player.userId },
      data: {
        displayName,
        ...(own ? { phone: parsed.phone || null } : {}),
        preferredLocale: parsed.preferredLocale,
        ...(communicationsEnabled && player.userId === currentUser.id && currentUser.emailVerified ? { receivesCompetitionAlerts } : {})
      }
    });
  }

  await prisma.$transaction(async (tx) => {
    await syncFederationManagerAccount(tx, player.id, player.userId);
    await syncClubManagerAccount(tx, player.id, player.userId);
  });

  if (isAdmin && parsed.clubId) {
    const season = await getDefaultSeason();
    const club = await prisma.club.findUniqueOrThrow({ where: { id: parsed.clubId } });
    await prisma.playerClubMembership.upsert({
      where: {
        playerId_clubId_seasonId: {
          playerId: player.id,
          clubId: club.id,
          seasonId: season.id
        }
      },
      update: { clubNameAtThatTime: club.name },
      create: {
        playerId: player.id,
        clubId: club.id,
        seasonId: season.id,
        clubNameAtThatTime: club.name,
        fromDate: season.startsAt
      }
    });
  }

  const affectedTeamIds = await syncOpenPlayerNameSnapshots(player.id, displayName);

  revalidatePath("/admin/players");
  revalidatePath(`/players/${player.id}`);
  revalidatePath(`/players/${player.id}/edit`);
  affectedTeamIds.forEach((teamId) => revalidatePath(`/teams/${teamId}`));
  if (returnTo) redirect(returnTo);
  redirect(`/players/${player.id}?saved=1`);
}

export async function changePlayerPasswordAction(formData: FormData) {
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const parsed = playerPasswordSchema.parse({
    playerId: textValue(formData.get("playerId")),
    currentPassword: textValue(formData.get("currentPassword")),
    newPassword: textValue(formData.get("newPassword")),
    confirmPassword: textValue(formData.get("confirmPassword"))
  });
  const player = await prisma.player.findUnique({
    where: { id: parsed.playerId },
    include: { user: { include: { credential: true } } }
  });

  if (!player?.userId || !player.user) {
    throw new Error("Este jugador no tiene usuario asociado.");
  }

  if (!isAdmin && player.userId !== currentUser.id) {
    throw new Error("Solo puedes modificar tu propia contraseña.");
  }

  if (!isAdmin) {
    if (!player.user.credential) {
      throw new Error("No hay credenciales locales configuradas para este usuario.");
    }

    const currentPasswordOk = parsed.currentPassword
      ? await bcrypt.compare(parsed.currentPassword, player.user.credential.passwordHash)
      : false;

    if (!currentPasswordOk) {
      throw new Error("La contraseña actual no es correcta.");
    }
  }

  const passwordHash = await bcrypt.hash(parsed.newPassword, 12);
  await prisma.authCredential.upsert({
    where: { userId: player.userId },
    update: {
      passwordHash,
      passwordChangedAt: new Date()
    },
    create: {
      userId: player.userId,
      passwordHash
    }
  });

  revalidatePath(`/players/${player.id}`);
  revalidatePath(`/players/${player.id}/edit`);
}

export async function updateUserOperationalRoleAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!hasRole(currentUser, "admin")) {
    throw new Error("Solo un admin puede modificar roles de usuario.");
  }

  const parsed = userOperationalRoleSchema.parse({
    userId: textValue(formData.get("userId")),
    role: textValue(formData.get("role"))
  });
  const user = await prisma.user.findUnique({
    where: { id: parsed.userId },
    include: { player: true }
  });

  if (!user) {
    throw new Error("Usuario no encontrado.");
  }

  await prisma.$transaction(async (tx) => {
    await tx.userRoleAssignment.upsert({
      where: { userId_role: { userId: user.id, role: "player" } },
      update: {},
      create: { userId: user.id, role: "player" }
    });

    for (const role of ["manager", "manager_fed"] as const) {
      if (parsed.role === role) {
        await tx.userRoleAssignment.upsert({
          where: { userId_role: { userId: user.id, role } },
          update: {},
          create: { userId: user.id, role }
        });
      } else {
        await tx.userRoleAssignment.deleteMany({
          where: { userId: user.id, role }
        });
      }
    }
  });

  revalidatePath("/admin/players");
  if (user.player) {
    revalidatePath(`/players/${user.player.id}`);
    revalidatePath(`/players/${user.player.id}/edit`);
  }
}

export async function savePlayerSkillQuestionnaireAction(formData: FormData) {
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const parsed = skillQuestionnaireSchema.parse({
    playerId: textValue(formData.get("playerId")),
    weeklyFrequency: textValue(formData.get("weeklyFrequency")),
    squashExperience: textValue(formData.get("squashExperience")),
    competitionExperience: textValue(formData.get("competitionExperience")),
    technicalConfidence: textValue(formData.get("technicalConfidence")),
    tacticalKnowledge: textValue(formData.get("tacticalKnowledge"))
  });
  const player = await prisma.player.findUniqueOrThrow({
    where: { id: parsed.playerId },
    select: { id: true, userId: true, skillLevelConfirmed: true }
  });

  if (!isAdmin && player.userId !== currentUser.id) {
    throw new Error("Solo puedes definir el nivel de tu propia ficha.");
  }

  if (player.skillLevelConfirmed) {
    throw new Error("El cuestionario de nivel ya está cerrado. Un administrador debe volver a habilitarlo.");
  }

  await prisma.player.update({
    where: { id: player.id },
    data: {
      skillLevel: initialSkillLevelFromQuestionnaire(parsed),
      skillLevelConfirmed: true,
      skillReliability: 0,
      skillQuestionnaire: parsed
    }
  });

  revalidatePath(`/players/${player.id}`);
  revalidatePath(`/players/${player.id}/edit`);
  redirect(`/players/${player.id}/edit?saved=1`);
}

export async function reopenPlayerSkillQuestionnaireAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!hasRole(currentUser, "admin")) {
    throw new Error("Solo un admin puede volver a habilitar el cuestionario.");
  }

  const parsed = playerIdSchema.parse({
    playerId: textValue(formData.get("playerId"))
  });

  await prisma.player.update({
    where: { id: parsed.playerId },
    data: {
      skillLevelConfirmed: false,
      skillQuestionnaire: Prisma.JsonNull
    }
  });

  revalidatePath(`/players/${parsed.playerId}`);
  revalidatePath(`/players/${parsed.playerId}/edit`);
  redirect(`/players/${parsed.playerId}/edit?saved=1`);
}

export async function saveFederationManagerAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!hasRole(currentUser, "admin")) {
    throw new Error("Solo un admin puede modificar federaciones.");
  }

  const parsed = federationManagerSchema.parse({
    federationId: textValue(formData.get("federationId")),
    managerSelection: textValue(formData.get("managerSelection")) ?? ""
  });
  const selection = parseManagerSelection(parsed.managerSelection);
  let managerPlayerId: string | null = null;
  let managerUserId: string | null = null;

  if (selection?.kind === "player") {
    const player = await prisma.player.findUnique({
      where: { id: selection.id },
      select: { id: true, userId: true, mergedIntoPlayerId: true }
    });
    if (!player || player.mergedIntoPlayerId) {
      throw new Error("No se ha encontrado una ficha de jugador vigente.");
    }
    managerPlayerId = player.id;
    managerUserId = player.userId;
  } else if (selection?.kind === "user") {
    const user = await prisma.user.findUnique({
      where: { id: selection.id },
      select: { id: true, player: { select: { id: true } } }
    });
    if (!user) throw new Error("No se ha encontrado la cuenta seleccionada.");
    managerUserId = user.id;
    managerPlayerId = user.player?.id ?? null;
  }

  await prisma.$transaction(async (tx) => {
    await tx.federation.update({
      where: { id: parsed.federationId },
      data: { managerPlayerId, managerUserId, updatedAt: new Date() }
    });
    if (managerUserId) {
      await tx.userRoleAssignment.upsert({
        where: { userId_role: { userId: managerUserId, role: "manager_fed" } },
        update: {},
        create: { userId: managerUserId, role: "manager_fed" }
      });
    }
  });

  revalidatePath("/admin/federations");
  revalidatePath("/manager/tournaments");
  redirect(`/admin/federations?saved=${Date.now()}`);
}

export async function updateEntityActivityAction(formData: FormData) {
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const isFederationManager = hasRole(currentUser, "manager_fed");
  const parsed = entityActivitySchema.parse({
    entityType: textValue(formData.get("entityType")),
    entityId: textValue(formData.get("entityId")),
    active: textValue(formData.get("active"))
  });
  const active = parsed.active === "true";

  if (!isAdmin && !(isFederationManager && parsed.entityType === "club")) {
    throw new Error("No tienes permiso para modificar el estado de esta entidad.");
  }

  if (!isAdmin && !(await prisma.club.count({
    where: { id: parsed.entityId, federation: { is: { managerUserId: currentUser.id } } }
  }))) {
    throw new Error("Solo puedes gestionar clubes de tu federación.");
  }

  await prisma.$transaction(async (tx) => {
    let changed = 0;

    if (parsed.entityType === "player") {
      const result = await tx.player.updateMany({
        where: { id: parsed.entityId, active: !active, mergedIntoPlayerId: null },
        data: { active, updatedAt: new Date() }
      });
      changed = result.count;
    } else if (parsed.entityType === "club") {
      const result = await tx.club.updateMany({
        where: {
          id: parsed.entityId,
          active: !active,
          ...(!isAdmin ? { federation: { is: { managerUserId: currentUser.id } } } : {})
        },
        data: { active, updatedAt: new Date() }
      });
      changed = result.count;
    } else {
      const result = await tx.federation.updateMany({
        where: { id: parsed.entityId, active: !active },
        data: { active, updatedAt: new Date() }
      });
      changed = result.count;
    }

    if (changed) {
      await tx.entityActivityChange.create({
        data: {
          entityType: parsed.entityType,
          entityId: parsed.entityId,
          previousActive: !active,
          active,
          actorUserId: currentUser.id
        }
      });
    }
  });

  revalidatePath("/");
  revalidatePath("/admin/visibility");
  revalidatePath("/admin/players");
  revalidatePath("/admin/clubs");
  revalidatePath("/admin/federations");
  revalidatePath("/admin/leagues/new");
  revalidatePath("/manager/tournaments/new");
  if (parsed.entityType === "club") revalidatePath(`/clubs/${parsed.entityId}`);
  if (parsed.entityType === "player") revalidatePath(`/players/${parsed.entityId}`);

  const kind = textValue(formData.get("returnKind"));
  const status = textValue(formData.get("returnStatus"));
  const search = textValue(formData.get("returnSearch"))?.slice(0, 100);
  const query = new URLSearchParams({
    kind: kind === "players" || kind === "users" ? "users" : kind === "federations" ? kind : "clubs",
    status: status === "active" || status === "inactive" ? status : "all",
    saved: "1"
  });
  if (search) query.set("q", search);
  redirect(`/admin/visibility?${query}`);
}

export async function updateUserSuspensionAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!hasRole(currentUser, "admin")) {
    throw new Error("Solo un admin puede suspender o reactivar usuarios.");
  }

  const parsed = userSuspensionSchema.parse({
    userId: textValue(formData.get("userId")),
    action: textValue(formData.get("action")),
    reason: textValue(formData.get("reason"))
  });

  if (parsed.userId === currentUser.id) {
    throw new Error("No puedes suspender tu propia cuenta.");
  }

  const user = await prisma.user.findUnique({
    where: { id: parsed.userId },
    include: { player: true }
  });

  if (!user) {
    throw new Error("Usuario no encontrado.");
  }

  if (parsed.action === "suspend") {
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: {
          suspendedAt: new Date(),
          suspendedByUserId: currentUser.id,
          suspensionReason: parsed.reason ?? null
        }
      }),
      prisma.authSession.deleteMany({ where: { userId: user.id } })
    ]);
  } else {
    await prisma.user.update({
      where: { id: user.id },
      data: {
        suspendedAt: null,
        suspendedByUserId: null,
        suspensionReason: null
      }
    });
  }

  revalidatePath("/admin/players");
  if (user.player) {
    revalidatePath(`/players/${user.player.id}`);
    revalidatePath(`/players/${user.player.id}/edit`);
  }
}

export async function reviewPlayerLinkRequestAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!hasRole(currentUser, "admin")) {
    throw new Error("Solo un admin puede revisar solicitudes de vinculación.");
  }

  const parsed = playerLinkRequestSchema.parse({
    requestId: textValue(formData.get("requestId")),
    action: textValue(formData.get("action"))
  });

  const request = await prisma.playerLinkRequest.findUnique({
    where: { id: parsed.requestId },
    include: {
      user: { include: { player: true } },
      candidatePlayer: true
    }
  });

  if (!request || request.status !== "pending") {
    throw new Error("Solicitud no encontrada o ya revisada.");
  }

  if (parsed.action === "reject") {
    await prisma.playerLinkRequest.update({
      where: { id: request.id },
      data: {
        status: "rejected",
        reviewedByUserId: currentUser.id,
        reviewedAt: new Date()
      }
    });
  } else {
    if (request.user.player) {
      throw new Error("El usuario ya tiene una ficha de jugador vinculada.");
    }

    if (request.candidatePlayer.userId) {
      throw new Error("La ficha candidata ya tiene una cuenta vinculada.");
    }

    if (request.candidatePlayer.mergedIntoPlayerId) {
      throw new Error("La ficha candidata ya está fusionada con otra ficha principal.");
    }

    await prisma.$transaction(async (tx) => {
      await tx.player.update({
        where: { id: request.candidatePlayerId },
        data: { userId: request.userId }
      });
      await tx.user.update({
        where: { id: request.userId },
        data: {
          displayName: `${request.candidatePlayer.firstName} ${request.candidatePlayer.lastName}`
        }
      });
      await tx.playerLinkRequest.update({
        where: { id: request.id },
        data: {
          status: "approved",
          reviewedByUserId: currentUser.id,
          reviewedAt: new Date()
        }
      });
      await tx.playerLinkRequest.updateMany({
        where: { userId: request.userId, status: "pending", id: { not: request.id } },
        data: {
          status: "rejected",
          reviewedByUserId: currentUser.id,
          reviewedAt: new Date()
        }
      });
      await syncFederationManagerAccount(tx, request.candidatePlayerId, request.userId);
      await syncClubManagerAccount(tx, request.candidatePlayerId, request.userId);
    });
  }

  revalidatePath("/admin/players");
  revalidatePath("/admin/players/duplicates");
  revalidatePath(`/players/${request.candidatePlayerId}`);
  revalidatePath(`/players/${request.candidatePlayerId}/edit`);
}

export async function mergePlayerProfilesAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!hasRole(currentUser, "admin")) {
    throw new Error("Solo un admin puede fusionar fichas de jugador.");
  }

  const parsed = playerMergeSchema.parse({
    primaryPlayerId: textValue(formData.get("primaryPlayerId")),
    duplicatePlayerId: textValue(formData.get("duplicatePlayerId"))
  });

  if (parsed.primaryPlayerId === parsed.duplicatePlayerId) {
    throw new Error("Selecciona dos fichas distintas.");
  }

  await prisma.$transaction(async (tx) => {
    const [primary, duplicate] = await Promise.all([
      tx.player.findUnique({ where: { id: parsed.primaryPlayerId }, include: { user: true } }),
      tx.player.findUnique({ where: { id: parsed.duplicatePlayerId }, include: { user: true } })
    ]);

    if (!primary || !duplicate) {
      throw new Error("No se han encontrado las fichas seleccionadas.");
    }

    if (duplicate.mergedIntoPlayerId) {
      throw new Error("La ficha duplicada ya está fusionada.");
    }

    if (primary.mergedIntoPlayerId) {
      throw new Error("La ficha principal ya está fusionada en otra ficha.");
    }

    if (primary.userId && duplicate.userId && primary.userId !== duplicate.userId) {
      throw new Error("No se pueden fusionar dos fichas con cuentas de usuario distintas.");
    }

    const displayName = `${primary.firstName} ${primary.lastName}`;
    const beforeData = JSON.parse(JSON.stringify({ primary, duplicate }));

    if (!primary.userId && duplicate.userId) {
      await tx.player.update({
        where: { id: duplicate.id },
        data: { userId: null }
      });
      await tx.player.update({
        where: { id: primary.id },
        data: { userId: duplicate.userId }
      });
    }

    const duplicateFederation = await tx.federation.findUnique({
      where: { managerPlayerId: duplicate.id },
      select: { id: true }
    });
    if (duplicateFederation) {
      const primaryFederation = await tx.federation.findUnique({
        where: { managerPlayerId: primary.id },
        select: { id: true }
      });
      if (primaryFederation) {
        throw new Error("Las dos fichas son responsables de federaciones distintas.");
      }
      await tx.federation.update({
        where: { id: duplicateFederation.id },
        data: { managerPlayerId: primary.id, updatedAt: new Date() }
      });
    }
    await syncFederationManagerAccount(tx, primary.id, primary.userId ?? duplicate.userId);

    const duplicateClub = await tx.club.findUnique({
      where: { managerPlayerId: duplicate.id },
      select: { id: true }
    });
    if (duplicateClub) {
      const primaryClub = await tx.club.findUnique({
        where: { managerPlayerId: primary.id },
        select: { id: true }
      });
      if (primaryClub) {
        throw new Error("Las dos fichas son responsables de clubes distintos.");
      }
      await tx.club.update({
        where: { id: duplicateClub.id },
        data: { managerPlayerId: primary.id, updatedAt: new Date() }
      });
    }
    await syncClubManagerAccount(tx, primary.id, primary.userId ?? duplicate.userId);

    await tx.$executeRaw`
      DELETE FROM player_club_memberships duplicate_membership
      WHERE duplicate_membership.player_id = ${duplicate.id}
        AND EXISTS (
          SELECT 1 FROM player_club_memberships primary_membership
          WHERE primary_membership.player_id = ${primary.id}
            AND primary_membership.club_id = duplicate_membership.club_id
            AND primary_membership.season_id = duplicate_membership.season_id
        )
    `;
    await tx.$executeRaw`UPDATE player_club_memberships SET player_id = ${primary.id} WHERE player_id = ${duplicate.id}`;

    await tx.$executeRaw`
      DELETE FROM team_rosters duplicate_roster
      WHERE duplicate_roster.player_id = ${duplicate.id}
        AND EXISTS (
          SELECT 1 FROM team_rosters primary_roster
          WHERE primary_roster.player_id = ${primary.id}
            AND primary_roster.team_id = duplicate_roster.team_id
            AND primary_roster.season_id = duplicate_roster.season_id
            AND primary_roster.category_id = duplicate_roster.category_id
        )
    `;
    await tx.$executeRaw`
      UPDATE team_rosters
      SET player_id = ${primary.id}, player_name_at_that_time = ${displayName}
      WHERE player_id = ${duplicate.id}
    `;

    await tx.$executeRaw`
      DELETE FROM tournament_registrations duplicate_registration
      WHERE duplicate_registration.player_id = ${duplicate.id}
        AND EXISTS (
          SELECT 1 FROM tournament_registrations primary_registration
          WHERE primary_registration.player_id = ${primary.id}
            AND primary_registration.competition_category_id = duplicate_registration.competition_category_id
        )
    `;
    await tx.$executeRaw`
      UPDATE tournament_registrations
      SET player_id = ${primary.id}, player_name_at_registration = ${displayName}
      WHERE player_id = ${duplicate.id}
    `;

    await tx.$executeRaw`
      DELETE FROM competition_participants duplicate_participant
      WHERE duplicate_participant.player_id = ${duplicate.id}
        AND EXISTS (
          SELECT 1 FROM competition_participants primary_participant
          WHERE primary_participant.player_id = ${primary.id}
            AND primary_participant.competition_category_id = duplicate_participant.competition_category_id
        )
    `;
    await tx.$executeRaw`UPDATE competition_participants SET player_id = ${primary.id} WHERE player_id = ${duplicate.id}`;

    await tx.$executeRaw`
      DELETE FROM club_join_requests duplicate_request
      WHERE duplicate_request.player_id = ${duplicate.id}
        AND EXISTS (
          SELECT 1 FROM club_join_requests primary_request
          WHERE primary_request.player_id = ${primary.id}
            AND primary_request.club_id = duplicate_request.club_id
            AND primary_request.season_id IS NOT DISTINCT FROM duplicate_request.season_id
        )
    `;
    await tx.$executeRaw`UPDATE club_join_requests SET player_id = ${primary.id} WHERE player_id = ${duplicate.id}`;

    await tx.$executeRaw`
      DELETE FROM tournament_seeds duplicate_seed
      WHERE duplicate_seed.player_id = ${duplicate.id}
        AND EXISTS (
          SELECT 1 FROM tournament_seeds primary_seed
          WHERE primary_seed.player_id = ${primary.id}
            AND primary_seed.competition_category_id = duplicate_seed.competition_category_id
        )
    `;
    await tx.$executeRaw`
      UPDATE tournament_seeds
      SET player_id = ${primary.id}, player_name_at_time = ${displayName}
      WHERE player_id = ${duplicate.id}
    `;

    await tx.$executeRaw`
      UPDATE tournament_draw_entries
      SET player_id = ${primary.id}, player_name_at_time = ${displayName}
      WHERE player_id = ${duplicate.id}
    `;

    await tx.$executeRaw`
      DELETE FROM individual_ranking_snapshots duplicate_snapshot
      WHERE duplicate_snapshot.player_id = ${duplicate.id}
        AND EXISTS (
          SELECT 1 FROM individual_ranking_snapshots primary_snapshot
          WHERE primary_snapshot.player_id = ${primary.id}
            AND primary_snapshot.season_id = duplicate_snapshot.season_id
            AND primary_snapshot.competition_id = duplicate_snapshot.competition_id
            AND primary_snapshot.competition_category_id = duplicate_snapshot.competition_category_id
        )
    `;
    await tx.$executeRaw`
      UPDATE individual_ranking_snapshots
      SET player_id = ${primary.id}, player_name_at_that_time = ${displayName}
      WHERE player_id = ${duplicate.id}
    `;

    await tx.$executeRaw`
      UPDATE court_reservations
      SET player_id = ${primary.id}
      WHERE player_id = ${duplicate.id}
    `;
    await tx.$executeRaw`
      UPDATE court_reservations
      SET partner_player_id = ${primary.id}
      WHERE partner_player_id = ${duplicate.id}
    `;

    await tx.$executeRaw`
      UPDATE matches
      SET
        home_player_name_at_match_time = CASE WHEN home_player_id = ${duplicate.id} THEN ${displayName} ELSE home_player_name_at_match_time END,
        away_player_name_at_match_time = CASE WHEN away_player_id = ${duplicate.id} THEN ${displayName} ELSE away_player_name_at_match_time END,
        home_player_id = CASE WHEN home_player_id = ${duplicate.id} THEN ${primary.id} ELSE home_player_id END,
        away_player_id = CASE WHEN away_player_id = ${duplicate.id} THEN ${primary.id} ELSE away_player_id END,
        winner_player_id = CASE WHEN winner_player_id = ${duplicate.id} THEN ${primary.id} ELSE winner_player_id END,
        walkover_by_player_id = CASE WHEN walkover_by_player_id = ${duplicate.id} THEN ${primary.id} ELSE walkover_by_player_id END,
        retired_by_player_id = CASE WHEN retired_by_player_id = ${duplicate.id} THEN ${primary.id} ELSE retired_by_player_id END
      WHERE home_player_id = ${duplicate.id}
        OR away_player_id = ${duplicate.id}
        OR winner_player_id = ${duplicate.id}
        OR walkover_by_player_id = ${duplicate.id}
        OR retired_by_player_id = ${duplicate.id}
    `;

    await tx.playerLinkRequest.updateMany({
      where: { candidatePlayerId: duplicate.id, status: "pending" },
      data: {
        status: "rejected",
        reviewedByUserId: currentUser.id,
        reviewedAt: new Date()
      }
    });
    if (duplicate.userId) {
      await tx.playerLinkRequest.updateMany({
        where: { userId: duplicate.userId, status: "pending" },
        data: {
          candidatePlayerId: primary.id,
          updatedAt: new Date()
        }
      });
    }

    await tx.player.update({
      where: { id: duplicate.id },
      data: {
        userId: null,
        mergedIntoPlayerId: primary.id,
        mergedAt: new Date()
      }
    });

    await tx.playerMergeLog.create({
      data: {
        primaryPlayerId: primary.id,
        duplicatePlayerId: duplicate.id,
        mergedByUserId: currentUser.id,
        beforeData
      }
    });
  });

  revalidatePath("/admin/players");
  revalidatePath("/admin/players/duplicates");
  revalidatePath(`/players/${parsed.primaryPlayerId}`);
  revalidatePath(`/players/${parsed.duplicatePlayerId}`);
  redirect(`/players/${parsed.primaryPlayerId}`);
}

export async function requestJoinClubAction(formData: FormData) {
  const currentUser = await requireUser();
  const { t } = await getDictionary();
  const parsed = clubJoinRequestSchema.parse({
    playerId: textValue(formData.get("playerId")),
    clubId: textValue(formData.get("clubId"))
  });

  const [player, club, season] = await Promise.all([
    prisma.player.findUnique({
      where: { id: parsed.playerId },
      include: { user: true }
    }),
    prisma.club.findFirst({
      where: { ...activeClubWhere, id: parsed.clubId },
      include: { manager: true }
    }),
    getMembershipSeason()
  ]);

  if (!player || player.userId !== currentUser.id) {
    throw new Error("Solo puedes solicitar club desde tu propia ficha.");
  }

  if (player.mergedIntoPlayerId) {
    throw new Error("Esta ficha está fusionada con otra ficha principal.");
  }

  if (!player.active) {
    throw new Error("La ficha de jugador no está activa.");
  }

  if (!club) {
    throw new Error("El club no está activo para nuevas solicitudes.");
  }

  const currentMembership = await prisma.playerClubMembership.findFirst({
    where: {
      playerId: player.id,
      toDate: null,
      season: {
        status: "active",
        startsAt: { lte: new Date() },
        endsAt: { gte: new Date() }
      }
    },
    include: { club: true }
  });

  if (currentMembership) {
    redirect(`/players/${player.id}/edit?joinAlready=1`);
  }

  await prisma.clubJoinRequest.upsert({
    where: {
      playerId_clubId_seasonId: {
        playerId: player.id,
        clubId: club.id,
        seasonId: season.id
      }
    },
    update: {
      status: "pending",
      requestedAt: new Date(),
      resolvedAt: null,
      resolvedByUserId: null,
      notes: null
    },
    create: {
      playerId: player.id,
      clubId: club.id,
      seasonId: season.id,
      status: "pending"
    }
  });

  const url = `${appBaseUrl()}/clubs/${club.id}`;
  const playerName = `${player.firstName} ${player.lastName}`;
  const notificationRecipients = club.manager?.email
    ? [club.manager.email]
    : (await prisma.user.findMany({
        where: { roles: { some: { role: "admin" } } },
        select: { email: true }
      })).map((admin) => admin.email);

  if (notificationRecipients.length) {
    try {
      await Promise.all(
        notificationRecipients.map((recipient) => sendTransactionalEmail({
          to: recipient,
          subject: t.clubJoinRequestEmailSubject,
          text: `${playerName} ${t.clubJoinRequestEmailText} ${club.name}\n\n${url}`,
          html: clubJoinRequestEmailHtml({
            title: t.clubJoinRequestEmailTitle,
            text: `${playerName} ${t.clubJoinRequestEmailText} ${club.name}.`,
            cta: t.reviewClubJoinRequests,
            url
          })
        })
      ));
    } catch (error) {
      console.error("Club join request email failed", error);
      revalidatePath(`/players/${player.id}/edit`);
      redirect(`/players/${player.id}/edit?joinEmailFailed=1`);
    }
  } else {
    revalidatePath(`/players/${player.id}/edit`);
    revalidatePath(`/clubs/${club.id}`);
    redirect(`/players/${player.id}/edit?joinEmailFailed=1`);
  }

  revalidatePath(`/players/${player.id}/edit`);
  revalidatePath(`/clubs/${club.id}`);
  redirect(`/players/${player.id}/edit?joinRequested=1`);
}

export async function reviewClubJoinRequestAction(formData: FormData) {
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const parsed = clubJoinReviewSchema.parse({
    requestId: textValue(formData.get("requestId")),
    action: textValue(formData.get("action"))
  });

  const request = await prisma.clubJoinRequest.findUnique({
    where: { id: parsed.requestId },
    include: {
      player: true,
      club: true,
      season: true
    }
  });

  if (!request || request.status !== "pending") {
    throw new Error("Solicitud no encontrada o ya revisada.");
  }

  if (!isAdmin && !isManagerFor(currentUser, request.club.managerUserId)) {
    throw new Error("Solo el responsable del club puede revisar esta solicitud.");
  }

  if (parsed.action === "reject") {
    await prisma.clubJoinRequest.update({
      where: { id: request.id },
      data: {
        status: "rejected",
        resolvedAt: new Date(),
        resolvedByUserId: currentUser.id
      }
    });
  } else {
    if (!request.seasonId) {
      throw new Error("La solicitud no tiene temporada asociada.");
    }
    if (!request.season) {
      throw new Error("No se ha encontrado la temporada de la solicitud.");
    }

    const existingMembership = await prisma.playerClubMembership.findFirst({
      where: {
        playerId: request.playerId,
        seasonId: request.seasonId
      }
    });

    if (existingMembership) {
      throw new Error("Este jugador ya pertenece a un club en esta temporada.");
    }

    await prisma.$transaction([
      prisma.playerClubMembership.create({
        data: {
          playerId: request.playerId,
          clubId: request.clubId,
          seasonId: request.seasonId,
          clubNameAtThatTime: request.club.name,
          fromDate: request.season.startsAt
        }
      }),
      prisma.clubJoinRequest.update({
        where: { id: request.id },
        data: {
          status: "approved",
          resolvedAt: new Date(),
          resolvedByUserId: currentUser.id
        }
      }),
      prisma.clubJoinRequest.updateMany({
        where: {
          playerId: request.playerId,
          seasonId: request.seasonId,
          status: "pending",
          id: { not: request.id }
        },
        data: {
          status: "rejected",
          resolvedAt: new Date(),
          resolvedByUserId: currentUser.id,
          notes: "Rejected automatically because another club request was accepted for the season."
        }
      })
    ]);
  }

  revalidatePath(`/clubs/${request.clubId}`);
  revalidatePath(`/clubs/${request.clubId}/edit`);
  revalidatePath(`/players/${request.playerId}`);
  revalidatePath(`/players/${request.playerId}/edit`);
  redirect(`/clubs/${request.clubId}?joinReviewed=1`);
}

export async function saveClubAction(formData: FormData) {
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const returnTo = returnToListPath(formData.get("returnTo"));
  const logoUrl = await readClubLogo(formData);
  const parsedResult = clubSchema.safeParse({
    clubId: textValue(formData.get("clubId")),
    name: textValue(formData.get("name")),
    city: textValue(formData.get("city")),
    province: textValue(formData.get("province")),
    address: textValue(formData.get("address")),
    postalCode: textValue(formData.get("postalCode")),
    availableCourts: textValue(formData.get("availableCourts")) ?? "0",
    phone: textValue(formData.get("phone")),
    managesCourtBookings: formData.get("managesCourtBookings") === "on",
    publicCourtAccess: formData.get("publicCourtAccess") === "on",
    closedDays: formData.get("closedDays")?.toString(),
    websiteUrl: textValue(formData.get("websiteUrl")) ?? "",
    managerSelection: textValue(formData.get("managerSelection")) ?? "",
    federationId: textValue(formData.get("federationId")) ?? ""
  });
  if (!parsedResult.success) {
    redirect("/admin/clubs?clubError=invalid");
  }
  const parsed = parsedResult.data;
  const existingClub = parsed.clubId
    ? await prisma.club.findUniqueOrThrow({
        where: { id: parsed.clubId },
        select: {
          managerUserId: true,
          address: true,
          city: true,
          province: true,
          postalCode: true,
          latitude: true,
          longitude: true
        }
      })
    : null;
  const shouldGeocode = hasClubLocationChanged(existingClub, parsed);
  const geocoding = shouldGeocode ? await geocodeClubAddress(parsed) : null;
  const geocodingData = shouldGeocode
    ? geocoding
      ? {
          latitude: geocoding.latitude,
          longitude: geocoding.longitude,
          geocodedAt: geocoding.geocodedAt,
          geocodingQuery: geocoding.geocodingQuery
        }
      : {
          latitude: null,
          longitude: null,
          geocodedAt: null,
          geocodingQuery: clubGeocodingQuery(parsed) || null
        }
    : {};

  if (!isAdmin) {
    if (!parsed.clubId) {
      throw new Error("Solo un admin puede crear clubes.");
    }

    if (!isManagerFor(currentUser, existingClub?.managerUserId)) {
      throw new Error("Solo puedes modificar el club que administras.");
    }
  }

  let managerPlayerId: string | null = null;
  let managerUserId: string | null = null;
  if (isAdmin) {
    const selection = parseManagerSelection(parsed.managerSelection);
    if (selection?.kind === "player") {
      const player = await prisma.player.findUnique({
        where: { id: selection.id },
        select: { id: true, userId: true, mergedIntoPlayerId: true }
      });
      if (!player || player.mergedIntoPlayerId) {
        throw new Error("No se ha encontrado una ficha de jugador vigente.");
      }
      managerPlayerId = player.id;
      managerUserId = player.userId;
    } else if (selection?.kind === "user") {
      const user = await prisma.user.findUnique({
        where: { id: selection.id },
        select: { id: true, player: { select: { id: true } } }
      });
      if (!user) throw new Error("No se ha encontrado la cuenta seleccionada.");
      managerUserId = user.id;
      managerPlayerId = user.player?.id ?? null;
    }
  }

  const club = parsed.clubId
    ? await prisma.club.update({
        where: { id: parsed.clubId },
        data: {
          name: parsed.name,
          city: parsed.city,
          province: parsed.province,
          address: parsed.address,
          postalCode: parsed.postalCode,
          ...geocodingData,
          availableCourts: parsed.availableCourts,
          phone: parsed.phone,
          managesCourtBookings: parsed.managesCourtBookings,
          publicCourtAccess: parsed.publicCourtAccess,
          websiteUrl: parsed.websiteUrl || null,
          logoUrl,
          managerUserId: isAdmin ? managerUserId : undefined,
          managerPlayerId: isAdmin ? managerPlayerId : undefined,
          federationId: isAdmin ? parsed.federationId || null : undefined
        }
      })
    : await prisma.club.create({
        data: {
          name: parsed.name,
          city: parsed.city,
          province: parsed.province,
          address: parsed.address,
          postalCode: parsed.postalCode,
          ...geocodingData,
          availableCourts: parsed.availableCourts,
          phone: parsed.phone,
          managesCourtBookings: parsed.managesCourtBookings,
          publicCourtAccess: parsed.publicCourtAccess,
          websiteUrl: parsed.websiteUrl || null,
          logoUrl: logoUrl ?? null,
          showContactPublic: false,
          managerUserId,
          managerPlayerId,
          federationId: parsed.federationId || null
        }
      });

  if (isAdmin && managerUserId) {
    await prisma.userRoleAssignment.upsert({
      where: { userId_role: { userId: managerUserId, role: "manager" } },
      update: {},
      create: { userId: managerUserId, role: "manager" }
    });
  }

  const closedDays = parseClosedDays(parsed.closedDays);
  await prisma.$transaction([
    prisma.courtClosedDay.deleteMany({ where: { clubId: club.id } }),
    ...closedDays.map((closedOn) =>
      prisma.courtClosedDay.create({
        data: {
          clubId: club.id,
          closedOn: new Date(`${closedOn}T00:00:00.000Z`),
          createdByUserId: currentUser.id,
          updatedByUserId: currentUser.id
        }
      })
    )
  ]);

  const season = await getDefaultSeason();
  const [membershipPlayerIds, rosterPlayerIds] = await Promise.all([
    prisma.playerClubMembership.findMany({
      where: { clubId: club.id, seasonId: season.id },
      select: { playerId: true }
    }),
    prisma.teamRoster.findMany({
      where: {
        seasonId: season.id,
        team: { clubId: club.id }
      },
      select: { playerId: true }
    })
  ]);

  await prisma.$executeRaw`
    INSERT INTO club_season_profiles (club_id, season_id, display_name)
    VALUES (${club.id}::uuid, ${season.id}::uuid, ${club.name})
    ON CONFLICT (club_id, season_id)
    DO UPDATE SET display_name = EXCLUDED.display_name, updated_at = now()
  `;
  await prisma.$transaction([
    prisma.playerClubMembership.updateMany({
      where: { clubId: club.id, seasonId: season.id },
      data: { clubNameAtThatTime: club.name }
    }),
    prisma.team.updateMany({
      where: { clubId: club.id, seasonId: season.id },
      data: { clubNameAtCreation: club.name }
    }),
    prisma.teamRoster.updateMany({
      where: {
        seasonId: season.id,
        team: { clubId: club.id }
      },
      data: { clubNameAtThatTime: club.name }
    })
  ]);
  await prisma.$transaction([
    prisma.$executeRaw`
      UPDATE team_ties tt
      SET home_team_name_at_time = t.name,
          home_club_name_at_time = ${club.name},
          updated_at = now()
      FROM teams t
      WHERE tt.home_team_id = t.id
        AND t.club_id = ${club.id}::uuid
        AND tt.season_id = ${season.id}::uuid
    `,
    prisma.$executeRaw`
      UPDATE team_ties tt
      SET away_team_name_at_time = t.name,
          away_club_name_at_time = ${club.name},
          updated_at = now()
      FROM teams t
      WHERE tt.away_team_id = t.id
        AND t.club_id = ${club.id}::uuid
        AND tt.season_id = ${season.id}::uuid
    `,
    prisma.$executeRaw`
      UPDATE matches m
      SET home_club_name_at_match_time = ${club.name},
          updated_at = now()
      WHERE m.home_club_id_at_match_time = ${club.id}::uuid
        AND m.season_id = ${season.id}::uuid
    `,
    prisma.$executeRaw`
      UPDATE matches m
      SET away_club_name_at_match_time = ${club.name},
          updated_at = now()
      WHERE m.away_club_id_at_match_time = ${club.id}::uuid
        AND m.season_id = ${season.id}::uuid
    `,
    prisma.$executeRaw`
      UPDATE matches m
      SET home_team_name_at_match_time = t.name,
          home_club_name_at_match_time = ${club.name},
          updated_at = now()
      FROM teams t
      WHERE m.home_team_id_at_match_time = t.id
        AND t.club_id = ${club.id}::uuid
        AND m.season_id = ${season.id}::uuid
    `,
    prisma.$executeRaw`
      UPDATE matches m
      SET away_team_name_at_match_time = t.name,
          away_club_name_at_match_time = ${club.name},
          updated_at = now()
      FROM teams t
      WHERE m.away_team_id_at_match_time = t.id
        AND t.club_id = ${club.id}::uuid
        AND m.season_id = ${season.id}::uuid
    `
  ]);

  revalidatePath("/admin/clubs");
  revalidatePath(`/clubs/${club.id}`);
  revalidatePath(`/clubs/${club.id}/edit`);
  revalidatePath("/manager/tournaments");
  new Set([...membershipPlayerIds, ...rosterPlayerIds].map((row) => row.playerId)).forEach((playerId) => {
    revalidatePath(`/players/${playerId}`);
  });
  if (returnTo) redirect(`${returnTo}?saved=${Date.now()}`);
  redirect(`/clubs/${club.id}/edit?saved=${Date.now()}`);
}

async function upsertCompetitionCategoryByDisplayName({
  competitionId,
  categoryId,
  displayName,
  format
}: {
  competitionId: string;
  categoryId: string;
  displayName: string;
  format: "league" | "knockout" | "round_robin";
}) {
  const existing = await prisma.competitionCategory.findFirst({
    where: { competitionId, displayName }
  });

  if (existing) {
    return prisma.competitionCategory.update({
      where: { id: existing.id },
      data: { categoryId, format }
    });
  }

  return prisma.competitionCategory.create({
    data: {
      competitionId,
      categoryId,
      displayName,
      format
    }
  });
}

async function rankingIdForCode(code: string) {
  if (!code || code === "none") return null;
  const ranking = await prisma.ranking.findUnique({
    where: { code },
    select: { id: true }
  });
  return ranking?.id ?? null;
}

export async function saveLeagueAction(formData: FormData) {
  if (!(await isFeatureEnabled("leagues"))) {
    throw new Error("La gestión de ligas no está activa.");
  }
  await requireAdmin();
  const returnTo = returnToListPath(formData.get("returnTo"));
  const shouldRegenerateSchedule = formData.get("mode")?.toString() === "regenerate" || !textValue(formData.get("competitionId"));
  const parsed = competitionSchema.parse({
    competitionId: textValue(formData.get("competitionId")),
    name: textValue(formData.get("name")),
    description: textValue(formData.get("description")),
    type: textValue(formData.get("type")) ?? "individual_league",
    rankingCode: textValue(formData.get("rankingCode")) ?? "none",
    bestOfSets: textValue(formData.get("bestOfSets")) ?? "5",
    registrationDeadline: textValue(formData.get("registrationDeadline")),
    startsAt: textValue(formData.get("startsAt")),
    matchFrequency: textValue(formData.get("matchFrequency")) ?? "biweekly",
    preferredMatchWeekday: textValue(formData.get("preferredMatchWeekday")) ?? "",
    hostClubId: textValue(formData.get("hostClubId")) ?? "",
    participantIds: toArray(formData, "participantIds")
  });

  const selectedRankingCode = leagueRankingCode(parsed.hostClubId, parsed.rankingCode);
  await assertSelectableRankingCode(selectedRankingCode, parsed.competitionId);

  if (!parsed.competitionId) {
    if (parsed.hostClubId && !(await prisma.club.count({ where: { ...activeClubWhere, id: parsed.hostClubId } }))) {
      throw new Error("El club no está activo para nuevas ligas.");
    }
    const participantIds = [...new Set(parsed.participantIds)];
    const activeParticipants = parsed.type === "individual_league"
      ? await prisma.player.count({ where: { ...activePlayerWhere, id: { in: participantIds } } })
      : await prisma.club.count({ where: { ...activeClubWhere, id: { in: participantIds } } });
    if (activeParticipants !== participantIds.length) {
      throw new Error("Hay participantes inactivos en la nueva liga.");
    }
  }

  const season = await getDefaultSeason();
  const category = await getDefaultCategory();
  const rankingScope = rankingScopeForCode(parsed.rankingCode);
  const rankingId = await rankingIdForCode(parsed.rankingCode);
  const competition = parsed.competitionId
    ? await prisma.competition.update({
        where: { id: parsed.competitionId },
        data: {
          name: parsed.name,
          description: parsed.description,
          type: parsed.type,
          rankingScope,
          rankingCode: parsed.rankingCode,
          rankingId,
          bestOfSets: parsed.bestOfSets,
          hostClubId: parsed.hostClubId || null,
          registrationDeadline: new Date(parsed.registrationDeadline),
          startsAt: new Date(parsed.startsAt),
          matchFrequency: parsed.matchFrequency,
          preferredMatchWeekday: parsed.preferredMatchWeekday || null
        }
      })
    : await prisma.competition.create({
        data: {
          seasonId: season.id,
          name: parsed.name,
          description: parsed.description,
          type: parsed.type,
          rankingScope,
          rankingCode: parsed.rankingCode,
          rankingId,
          bestOfSets: parsed.bestOfSets,
          hostClubId: parsed.hostClubId || null,
          status: "draft",
          registrationDeadline: new Date(parsed.registrationDeadline),
          startsAt: new Date(parsed.startsAt),
          endsAt: null,
          matchFrequency: parsed.matchFrequency,
          preferredMatchWeekday: parsed.preferredMatchWeekday || null
        }
      });

  if (!shouldRegenerateSchedule) {
    revalidatePath("/admin/leagues");
    revalidatePath(`/leagues/${competition.id}`);
    revalidatePath(`/leagues/${competition.id}/edit`);
    redirect(`/leagues/${competition.id}/edit?saved=1`);
  }

  const competitionCategory = await upsertCompetitionCategoryByDisplayName({
    competitionId: competition.id,
    categoryId: category.id,
    displayName: category.name,
    format: "league"
  });

  await prisma.competitionParticipant.deleteMany({
    where: { competitionCategoryId: competitionCategory.id }
  });
  await prisma.match.deleteMany({ where: { competitionId: competition.id } });
  await prisma.teamTie.deleteMany({ where: { competitionId: competition.id } });
  await prisma.leagueMatchday.deleteMany({ where: { competitionId: competition.id } });
  if (parsed.participantIds.length < 2) {
    await prisma.competition.update({
      where: { id: competition.id },
      data: { endsAt: null }
    });
    revalidatePath("/admin/leagues");
    revalidatePath(`/leagues/${competition.id}`);
    revalidatePath(`/leagues/${competition.id}/edit`);
    if (returnTo) redirect(returnTo);
    return;
  }

  if (parsed.type === "individual_league") {
    const players = await prisma.player.findMany({
      where: {
        id: { in: parsed.participantIds },
        ...(parsed.hostClubId
          ? { memberships: { some: { clubId: parsed.hostClubId, toDate: null } } }
          : {})
      },
      include: { memberships: { include: { club: true }, take: 1 } }
    });
    if (players.length < 2) {
      await prisma.competition.update({
        where: { id: competition.id },
        data: { endsAt: null }
      });
      revalidatePath("/admin/leagues");
      revalidatePath(`/leagues/${competition.id}`);
      revalidatePath(`/leagues/${competition.id}/edit`);
      if (returnTo) redirect(returnTo);
      return;
    }

    await Promise.all(players.map((player) => assertPlayerEligibleForCompetitionCategory(competitionCategory.id, player.id)));

    await prisma.competitionParticipant.createMany({
      data: players.map((player) => ({
        competitionId: competition.id,
        competitionCategoryId: competitionCategory.id,
        playerId: player.id
      }))
    });

    const rounds = generateRoundRobin(shuffle(players));
    const matchdays = await Promise.all(
      rounds.map((_, roundIndex) => {
        const window = leagueMatchdayWindow(parsed.startsAt, roundIndex, parsed.matchFrequency);
        return prisma.leagueMatchday.create({
          data: {
            seasonId: season.id,
            competitionId: competition.id,
            competitionCategoryId: competitionCategory.id,
            roundNumber: roundIndex + 1,
            startsAt: window.startsAt,
            endsAt: window.endsAt
          }
        });
      })
    );
    await prisma.match.createMany({
      data: rounds.flatMap((round, roundIndex) =>
        round.map(([home, away], matchIndex) => ({
          seasonId: season.id,
          competitionId: competition.id,
          competitionCategoryId: competitionCategory.id,
          leagueMatchdayId: matchdays[roundIndex].id,
          matchType: "individual_league",
          roundNumber: roundIndex + 1,
          matchOrder: matchIndex + 1,
          scheduledAt: leagueMatchDate(parsed.startsAt, roundIndex, matchIndex, parsed.matchFrequency, parsed.preferredMatchWeekday),
          status: "scheduled",
          homePlayerId: home.id,
          awayPlayerId: away.id,
          homeClubIdAtMatchTime: home.memberships[0]?.clubId ?? null,
          awayClubIdAtMatchTime: away.memberships[0]?.clubId ?? null,
          homePlayerNameAtMatchTime: `${home.firstName} ${home.lastName}`,
          awayPlayerNameAtMatchTime: `${away.firstName} ${away.lastName}`,
          homeClubNameAtMatchTime: home.memberships[0]?.club.name ?? null,
          awayClubNameAtMatchTime: away.memberships[0]?.club.name ?? null
        }))
      )
    });
  } else {
    const clubs = await prisma.club.findMany({
      where: {
        id: { in: parsed.participantIds },
        ...(parsed.hostClubId ? { id: parsed.hostClubId } : {})
      }
    });
    if (clubs.length < 2) {
      await prisma.competition.update({
        where: { id: competition.id },
        data: { endsAt: null }
      });
      revalidatePath("/admin/leagues");
      revalidatePath(`/leagues/${competition.id}`);
      revalidatePath(`/leagues/${competition.id}/edit`);
      if (returnTo) redirect(returnTo);
      return;
    }
    await prisma.competitionParticipant.createMany({
      data: clubs.map((club) => ({
        competitionId: competition.id,
        competitionCategoryId: competitionCategory.id,
        clubId: club.id
      }))
    });

    const teams = await Promise.all(
      clubs.map((club) =>
        prisma.team.upsert({
          where: {
            clubId_seasonId_categoryId_name: {
              clubId: club.id,
              seasonId: season.id,
              categoryId: category.id,
              name: `${club.name} Open`
            }
          },
          update: { clubNameAtCreation: club.name, rankingId: competition.rankingId },
          create: {
            clubId: club.id,
            seasonId: season.id,
            categoryId: category.id,
            rankingId: competition.rankingId,
            name: `${club.name} Open`,
            clubNameAtCreation: club.name
          }
        })
      )
    );

    const rounds = generateRoundRobin(shuffle(teams));
    const matchdays = await Promise.all(
      rounds.map((_, roundIndex) => {
        const window = leagueMatchdayWindow(parsed.startsAt, roundIndex, parsed.matchFrequency);
        return prisma.leagueMatchday.create({
          data: {
            seasonId: season.id,
            competitionId: competition.id,
            competitionCategoryId: competitionCategory.id,
            roundNumber: roundIndex + 1,
            startsAt: window.startsAt,
            endsAt: window.endsAt
          }
        });
      })
    );
    await prisma.teamTie.createMany({
      data: rounds.flatMap((round, roundIndex) =>
        round.map(([home, away], matchIndex) => ({
          seasonId: season.id,
          competitionId: competition.id,
          competitionCategoryId: competitionCategory.id,
          leagueMatchdayId: matchdays[roundIndex].id,
          scheduledAt: leagueMatchDate(parsed.startsAt, roundIndex, matchIndex, parsed.matchFrequency, parsed.preferredMatchWeekday),
          homeTeamId: home.id,
          awayTeamId: away.id,
          status: "scheduled",
          homeTeamNameAtTime: home.name,
          awayTeamNameAtTime: away.name,
          homeClubNameAtTime: home.clubNameAtCreation,
          awayClubNameAtTime: away.clubNameAtCreation
        }))
      )
    });
  }

  const latestMatchday = await prisma.leagueMatchday.findFirst({
    where: { competitionId: competition.id },
    orderBy: { endsAt: "desc" }
  });

  await prisma.competition.update({
    where: { id: competition.id },
    data: { endsAt: latestMatchday?.endsAt ?? null }
  });

  revalidatePath("/admin/leagues");
  revalidatePath(`/leagues/${competition.id}`);
  revalidatePath(`/leagues/${competition.id}/edit`);
  if (returnTo) redirect(returnTo);
}

export async function saveTournamentAction(formData: FormData) {
  if (!(await isFeatureEnabled("tournaments"))) {
    throw new Error("La gestión de torneos no está activa.");
  }
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const returnTo = returnToListPath(formData.get("returnTo"));
  const shouldGenerateDraw = formData.get("mode")?.toString() === "generate";
  const uploadedPosterUrl = await readTournamentPoster(formData);
  const parsed = tournamentSchema.parse({
    competitionId: textValue(formData.get("competitionId")),
    name: textValue(formData.get("name")),
    description: textValue(formData.get("description")),
    posterUrl: uploadedPosterUrl ?? textValue(formData.get("posterUrl")),
    hostClubId: textValue(formData.get("hostClubId")),
    refereeName: textValue(formData.get("refereeName")),
    rankingCode: textValue(formData.get("rankingCode")) ?? "none",
    bestOfSets: textValue(formData.get("bestOfSets")) ?? "5",
    registrationDeadline: textValue(formData.get("registrationDeadline")),
    startsAt: textValue(formData.get("startsAt")),
    endsAt: textValue(formData.get("endsAt")),
    categoryIds: toArray(formData, "categoryIds"),
    participantIds: toArray(formData, "participantIds"),
    seedPlayerIds: toArray(formData, "seedPlayerIds"),
    seedEntries: toArray(formData, "seedEntries")
  });

  await assertSelectableRankingCode(parsed.rankingCode, parsed.competitionId);

  let organizerFederationId: string | null = null;
  const federationCode = federationCodeForTournamentRanking(parsed.rankingCode);
  if (federationCode) {
    const matchingFederation = await prisma.federation.findFirst({
      where: { ranking: { code: federationCode }, active: true },
      select: { id: true }
    });
    organizerFederationId = matchingFederation?.id ?? null;
  }

  if (!parsed.competitionId) {
    if (!(await prisma.club.count({ where: { ...activeClubWhere, id: parsed.hostClubId } }))) {
      throw new Error("El club sede no está activo para nuevos torneos.");
    }
    if (organizerFederationId && !(await prisma.federation.count({ where: { id: organizerFederationId, active: true } }))) {
      throw new Error("La federación no está activa para nuevos torneos.");
    }
  }

  if (!isAdmin) {
    const managedClub = await prisma.club.findUniqueOrThrow({
      where: { id: parsed.hostClubId },
      include: { federation: true }
    });
    const managedFederation = organizerFederationId && !currentUser.previewAsPlayer
      ? await prisma.federation.findFirst({
          where: { id: organizerFederationId, managerUserId: currentUser.id },
          select: { id: true, code: true, ranking: { select: { code: true } } }
        })
      : null;

    if (!isManagerFor(currentUser, managedClub.managerUserId) && !managedFederation) {
      throw new Error("Solo puedes crear o modificar torneos de tu club o federación.");
    }

    if (managedFederation && managedClub.federationId !== managedFederation.id) {
      throw new Error("El club sede debe pertenecer a tu federación.");
    }

    if (managedFederation && !federationAllowsRanking(managedFederation.code, managedFederation.ranking?.code, parsed.rankingCode)) {
      throw new Error("El ránquing del torneo debe coincidir con el ránquing de la federación.");
    }

    if (parsed.competitionId) {
      const existing = await prisma.competition.findUniqueOrThrow({
        where: { id: parsed.competitionId }
      });

      if (isManagerFor(currentUser, managedClub.managerUserId) && existing.hostClubId !== parsed.hostClubId) {
        throw new Error("No puedes mover un torneo de club a otro club.");
      }

      if (managedFederation && existing.organizerFederationId !== managedFederation.id) {
        throw new Error("No puedes mover un torneo a otra federación.");
      }
    }
  }

  const tournamentStartsAt = new Date(parsed.startsAt);
  const tournamentSeason = tournamentSeasonForDate(tournamentStartsAt);
  const season = await prisma.season.upsert({
    where: { name: tournamentSeason.name },
    update: { startsAt: tournamentSeason.startsAt, endsAt: tournamentSeason.endsAt },
    create: { ...tournamentSeason, status: "active" }
  });
  const defaultCategory = await getDefaultCategory();
  const categoryIds = parsed.categoryIds.length ? parsed.categoryIds : [defaultCategory.id];
  const rankingScope = rankingScopeForCode(parsed.rankingCode);
  const rankingId = await rankingIdForCode(parsed.rankingCode);
  const competition = parsed.competitionId
    ? await prisma.competition.update({
        where: { id: parsed.competitionId },
        data: {
          seasonId: season.id,
          name: parsed.name,
          description: parsed.description,
          posterUrl: parsed.posterUrl || null,
          hostClubId: parsed.hostClubId,
          organizerFederationId,
          refereeName: parsed.refereeName,
          rankingScope,
          rankingCode: parsed.rankingCode,
          rankingId,
          bestOfSets: parsed.bestOfSets,
          registrationDeadline: new Date(parsed.registrationDeadline),
          startsAt: tournamentStartsAt,
          endsAt: new Date(parsed.endsAt)
        }
      })
    : await prisma.competition.create({
        data: {
          seasonId: season.id,
          type: "tournament",
          status: "registration_open",
          name: parsed.name,
          description: parsed.description,
          posterUrl: parsed.posterUrl || null,
          hostClubId: parsed.hostClubId,
          organizerFederationId,
          refereeName: parsed.refereeName,
          rankingScope,
          rankingCode: parsed.rankingCode,
          rankingId,
          bestOfSets: parsed.bestOfSets,
          registrationDeadline: new Date(parsed.registrationDeadline),
          startsAt: tournamentStartsAt,
          endsAt: new Date(parsed.endsAt)
        }
      });

  await prisma.competitionCategory.deleteMany({
    where: {
      competitionId: competition.id,
      categoryId: { notIn: categoryIds }
    }
  });

  const categoriesById = new Map((await prisma.category.findMany({
    where: { id: { in: categoryIds } }
  })).map((category) => [category.id, category]));

  await Promise.all(
    categoryIds.map((categoryId) => {
      const category = categoriesById.get(categoryId);
      return upsertCompetitionCategoryByDisplayName({
        competitionId: competition.id,
        categoryId,
        displayName: category?.name ?? "Open",
        format: "knockout"
      });
    })
  );

  const competitionCategories = await prisma.competitionCategory.findMany({
    where: { competitionId: competition.id },
    orderBy: { createdAt: "asc" }
  });
  const hostClub = await prisma.club.findUnique({
    where: { id: parsed.hostClubId },
    select: { id: true, name: true }
  });

  if (parsed.seedEntries.length) {
    for (const competitionCategory of competitionCategories) {
      const seedPlayerIds = parsed.seedEntries
        .map((entry) => {
          const [categoryId, playerId] = entry.split(":");
          return categoryId === competitionCategory.id ? playerId : null;
        })
        .filter(Boolean) as string[];
      await saveTournamentSeeds(competitionCategory.id, seedPlayerIds);
    }
  }

  if (!shouldGenerateDraw) {
    revalidatePath("/manager/tournaments");
    revalidatePath(`/tournaments/${competition.id}`);
    revalidatePath(`/tournaments/${competition.id}/edit`);
    if (returnTo) redirect(returnTo);
    return;
  }

  for (const competitionCategory of competitionCategories) {
    const participants = await prisma.competitionParticipant.findMany({
      where: { competitionCategoryId: competitionCategory.id, playerId: { not: null } },
      include: { player: true },
      orderBy: { createdAt: "asc" }
    });
    const players = participants.flatMap((participant) => participant.player ? [participant.player] : []);
    const storedSeeds = await prisma.tournamentSeed.findMany({
      where: { competitionCategoryId: competitionCategory.id },
      orderBy: { seedNumber: "asc" }
    });
    const seeds = storedSeeds
      .map((seed, index) => players.find((player) => player.id === seed.playerId) && { playerId: seed.playerId, index })
      .filter(Boolean) as Array<{ playerId: string; index: number }>;
    const format = players.length < 8 ? "round_robin" : "knockout";

    await prisma.$transaction([
      prisma.tournamentSeed.deleteMany({ where: { competitionCategoryId: competitionCategory.id } }),
      prisma.tournamentDrawEntry.deleteMany({ where: { competitionCategoryId: competitionCategory.id } }),
      prisma.match.deleteMany({ where: { competitionId: competition.id, competitionCategoryId: competitionCategory.id } }),
      prisma.competitionCategory.update({
        where: { id: competitionCategory.id },
        data: { format }
      })
    ]);

    if (seeds.length > 0) {
      await prisma.tournamentSeed.createMany({
        data: seeds.map((seed) => {
          const player = players.find((item) => item.id === seed.playerId)!;
          return {
            competitionCategoryId: competitionCategory.id,
            playerId: player.id,
            playerNameAtTime: `${player.firstName} ${player.lastName}`,
            seedNumber: seed.index + 1,
            suggested: false
          };
        })
      });
    }

    if (players.length < 2) continue;

    if (format === "round_robin") {
      const rounds = generateRoundRobin(shuffle(players));
      await prisma.match.createMany({
        data: rounds.flatMap((round, roundIndex) =>
          round.map(([home, away], matchIndex) => ({
            seasonId: season.id,
            competitionId: competition.id,
            competitionCategoryId: competitionCategory.id,
            matchType: "tournament_round_robin" as const,
            roundNumber: roundIndex + 1,
            matchOrder: matchIndex + 1,
            scheduledAt: tournamentMatchDate(competition.startsAt, "tournament_round_robin", roundIndex + 1, matchIndex + 1),
            status: "scheduled" as const,
            venueClubId: hostClub?.id ?? null,
            homePlayerId: home.id,
            awayPlayerId: away.id,
            homePlayerNameAtMatchTime: `${home.firstName} ${home.lastName}`,
            awayPlayerNameAtMatchTime: `${away.firstName} ${away.lastName}`,
            homeClubNameAtMatchTime: hostClub?.name ?? null
          }))
        )
      });
    } else {
      const bracketSize = nextPowerOfTwo(players.length);
      const entries = buildSeededBracketEntries(players, seeds, bracketSize);

      await prisma.tournamentDrawEntry.createMany({
        data: entries.map((player, index) => ({
          competitionCategoryId: competitionCategory.id,
          bracketType: "main",
          playerId: player?.id ?? null,
          playerNameAtTime: player ? `${player.firstName} ${player.lastName}` : null,
          seedNumber: player
            ? ((seeds.find((seed) => seed.playerId === player.id)?.index ?? -1) + 1 || null)
            : null,
          bracketPosition: index + 1,
          isBye: !player
        }))
      });

      if (bracketSize >= 8) {
        await prisma.tournamentDrawEntry.createMany({
          data: Array.from({ length: bracketSize / 2 }, (_, index) => ({
            competitionCategoryId: competitionCategory.id,
            bracketType: "consolation",
            playerId: null,
            playerNameAtTime: `Perdedor partido ${index + 1}`,
            bracketPosition: index + 1,
            isBye: false
          }))
        });
      }

      await prisma.match.createMany({
        data: Array.from({ length: bracketSize / 2 }, (_, index) => {
          const home = entries[index * 2];
          const away = entries[index * 2 + 1];
          return {
            seasonId: season.id,
            competitionId: competition.id,
            competitionCategoryId: competitionCategory.id,
            matchType: "tournament_knockout" as const,
            roundNumber: 1,
            bracketPosition: index + 1,
            scheduledAt: tournamentMatchDate(competition.startsAt, "tournament_knockout", 1, index + 1),
            status: home && away ? "scheduled" as const : "bye" as const,
            venueClubId: hostClub?.id ?? null,
            homePlayerId: home?.id ?? null,
            awayPlayerId: away?.id ?? null,
            winnerPlayerId: home && !away ? home.id : !home && away ? away.id : null,
            homePlayerNameAtMatchTime: home ? `${home.firstName} ${home.lastName}` : null,
            awayPlayerNameAtMatchTime: away ? `${away.firstName} ${away.lastName}` : null,
            homeClubNameAtMatchTime: hostClub?.name ?? null
          };
        })
      });

      if (bracketSize >= 4) {
        await prisma.match.create({
          data: {
            seasonId: season.id,
            competitionId: competition.id,
            competitionCategoryId: competitionCategory.id,
            matchType: "tournament_third_place" as const,
            roundNumber: Math.ceil(Math.log2(bracketSize)),
            bracketPosition: 1,
            scheduledAt: tournamentMatchDate(competition.startsAt, "tournament_third_place", Math.ceil(Math.log2(bracketSize)), 1),
            status: "scheduled" as const,
            venueClubId: hostClub?.id ?? null,
            homeClubNameAtMatchTime: hostClub?.name ?? null
          }
        });
      }

      const byeMatches = await prisma.match.findMany({
        where: {
          competitionId: competition.id,
          competitionCategoryId: competitionCategory.id,
          matchType: "tournament_knockout",
          status: "bye",
          winnerPlayerId: { not: null }
        },
        select: { id: true, winnerPlayerId: true },
        orderBy: { bracketPosition: "asc" }
      });

      for (const byeMatch of byeMatches) {
        await advanceTournamentResult(byeMatch.id, byeMatch.winnerPlayerId);
      }
    }
  }

  revalidatePath("/manager/tournaments");
  revalidatePath(`/tournaments/${competition.id}`);
  revalidatePath(`/tournaments/${competition.id}/edit`);
  if (returnTo) redirect(returnTo);
}

export async function registerSelfForTournamentAction(formData: FormData) {
  if (!(await isFeatureEnabled("tournament_online_registration"))) {
    throw new Error("La inscripción online a torneos no está activa.");
  }
  const currentUser = await requireUser();
  const parsed = tournamentRegistrationSchema.parse({
    competitionCategoryId: textValue(formData.get("competitionCategoryId"))
  });
  const player = await prisma.player.findUnique({
    where: { userId: currentUser.id },
    select: { id: true }
  });

  if (!player) {
    throw new Error("Debes tener perfil de jugador para inscribirte.");
  }

  await registerTournamentPlayer(parsed.competitionCategoryId, player.id, currentUser.id);
}

export async function registerPlayerForTournamentAction(formData: FormData) {
  if (!(await isFeatureEnabled("tournament_online_registration"))) {
    throw new Error("La inscripción online a torneos no está activa.");
  }
  const currentUser = await requireUser();
  const parsed = tournamentRegistrationSchema.parse({
    competitionCategoryId: textValue(formData.get("competitionCategoryId")),
    playerId: textValue(formData.get("playerId"))
  });
  const competitionCategory = await prisma.competitionCategory.findUniqueOrThrow({
    where: { id: parsed.competitionCategoryId },
    select: { competitionId: true }
  });
  await assertCanEditTournament(competitionCategory.competitionId, currentUser);

  if (!parsed.playerId) {
    throw new Error("Selecciona un jugador.");
  }

  await registerTournamentPlayer(parsed.competitionCategoryId, parsed.playerId, currentUser.id);
}

export async function saveTournamentSeedsAction(formData: FormData) {
  if (!(await isFeatureEnabled("tournaments"))) {
    throw new Error("La gestión de torneos no está activa.");
  }
  const currentUser = await requireUser();
  const parsed = tournamentSeedsSchema.parse({
    competitionCategoryId: textValue(formData.get("competitionCategoryId")),
    seedPlayerIds: toArray(formData, "seedPlayerIds")
  });
  const competitionCategory = await prisma.competitionCategory.findUniqueOrThrow({
    where: { id: parsed.competitionCategoryId },
    select: { competitionId: true }
  });

  await assertCanEditTournament(competitionCategory.competitionId, currentUser);
  await saveTournamentSeeds(parsed.competitionCategoryId, parsed.seedPlayerIds);
}

export async function suggestTournamentSeedsAction(formData: FormData) {
  if (!(await isFeatureEnabled("tournaments"))) {
    throw new Error("La gestión de torneos no está activa.");
  }
  const currentUser = await requireUser();
  const parsed = tournamentSeedsSchema.parse({
    competitionCategoryId: textValue(formData.get("competitionCategoryId")),
    seedPlayerIds: []
  });
  const competitionCategory = await prisma.competitionCategory.findUniqueOrThrow({
    where: { id: parsed.competitionCategoryId },
    include: {
      competition: true,
      participants: { include: { player: true } }
    }
  });

  await assertCanEditTournament(competitionCategory.competitionId, currentUser);

  const players = competitionCategory.participants.flatMap((participant) => participant.player ? [participant.player] : []);
  const maxSeeds = maxTournamentSeedCount(competitionCategory.competition.rankingCode, players.length);
  const rankingRows = competitionCategory.competition.rankingScope === "none"
    ? []
    : await getTournamentRankingRows(competitionCategory.competition.rankingCode, players.map((player) => player.id));
  const rankingPositions = new Map(rankingRows.map((row, index) => [row.playerId, { ...row, index }]));
  const hasRankingScores = rankingRows.some((row) => row.points > 0);
  const seedPlayerIds = players
    .map((player) => ({ player, ranking: rankingPositions.get(player.id) }))
    .sort((left, right) =>
      (hasRankingScores
        ? (left.ranking?.index ?? Number.MAX_SAFE_INTEGER) - (right.ranking?.index ?? Number.MAX_SAFE_INTEGER)
        : 0) ||
      left.player.lastName.localeCompare(right.player.lastName) ||
      left.player.firstName.localeCompare(right.player.firstName)
    )
    .slice(0, Math.min(maxSeeds, players.length))
    .map(({ player }) => player.id);

  await saveTournamentSeeds(parsed.competitionCategoryId, seedPlayerIds);
}

export async function saveTeamAction(formData: FormData) {
  if (!(await isFeatureEnabled("teams"))) {
    throw new Error("La gestión de equipos no está activa.");
  }
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const parsed = teamSchema.parse({
    teamId: textValue(formData.get("teamId")),
    name: textValue(formData.get("name")),
    showRosterPublic: formData.get("showRosterPublic") === "on"
  });
  const team = await prisma.team.findUniqueOrThrow({
    where: { id: parsed.teamId },
    include: { club: true, rosters: { select: { playerId: true } } }
  });

  if (!isAdmin && !isManagerFor(currentUser, team.club.managerUserId)) {
    throw new Error("Solo puedes modificar equipos de tu club.");
  }

  await prisma.$transaction(async (tx) => {
    await tx.team.update({
      where: { id: parsed.teamId },
      data: {
        name: parsed.name,
        showRosterPublic: parsed.showRosterPublic
      }
    });

    await tx.teamRoster.updateMany({
      where: {
        teamId: parsed.teamId,
        seasonId: team.seasonId
      },
      data: {
        teamNameAtThatTime: parsed.name,
        clubNameAtThatTime: team.club.name
      }
    });

    await tx.teamTie.updateMany({
      where: { homeTeamId: parsed.teamId, seasonId: team.seasonId },
      data: {
        homeTeamNameAtTime: parsed.name,
        homeClubNameAtTime: team.club.name
      }
    });

    await tx.teamTie.updateMany({
      where: { awayTeamId: parsed.teamId, seasonId: team.seasonId },
      data: {
        awayTeamNameAtTime: parsed.name,
        awayClubNameAtTime: team.club.name
      }
    });

    await tx.match.updateMany({
      where: { homeTeamIdAtMatchTime: parsed.teamId, seasonId: team.seasonId },
      data: {
        homeTeamNameAtMatchTime: parsed.name,
        homeClubNameAtMatchTime: team.club.name
      }
    });

    await tx.match.updateMany({
      where: { awayTeamIdAtMatchTime: parsed.teamId, seasonId: team.seasonId },
      data: {
        awayTeamNameAtMatchTime: parsed.name,
        awayClubNameAtMatchTime: team.club.name
      }
    });
  });

  revalidatePath(`/teams/${parsed.teamId}`);
  revalidatePath(`/teams/${parsed.teamId}/edit`);
  team.rosters.forEach((roster) => revalidatePath(`/players/${roster.playerId}`));
  redirect(`/teams/${parsed.teamId}`);
}

export async function saveFeatureSettingsAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!hasRole(currentUser, "admin")) {
    throw new Error("Solo un admin puede modificar la configuración de la aplicación.");
  }

  const parsed = featureSettingsSchema.parse({
    enabledFeatures: toArray(formData, "enabledFeatures")
  });
  const enabled = new Set(parsed.enabledFeatures);

  await prisma.$transaction(
    featureKeys.map((featureKey) =>
      prisma.appFeatureSetting.upsert({
        where: { featureKey },
        update: {
          enabled: isFeatureAvailable(featureKey) && enabled.has(featureKey),
          updatedByUserId: currentUser.id
        },
        create: {
          featureKey,
          enabled: isFeatureAvailable(featureKey) && enabled.has(featureKey),
          updatedByUserId: currentUser.id
        }
      })
    )
  );

  revalidatePath("/");
  revalidatePath("/admin/settings");
  revalidatePath("/admin/leagues");
  revalidatePath("/manager/tournaments");
  revalidatePath("/rankings");
  redirect("/admin/settings?saved=1");
}

export async function reserveCourtAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!(await isFeatureEnabled("court_bookings"))) {
    throw new Error("La gestión de reservas no está activa.");
  }

  const parsed = courtReservationSchema.parse({
    clubId: textValue(formData.get("clubId")),
    courtNumber: textValue(formData.get("courtNumber")),
    startsAt: textValue(formData.get("startsAt"))
  });
  const startsAt = new Date(parsed.startsAt);
  const slots = z.coerce.number().int().min(1).max(2).parse(formData.get("slots") ?? 1);
  const secondStart = courtSlotEnd(startsAt);
  const endsAt = slots === 2 ? courtSlotEnd(secondStart) : secondStart;

  if (!isBookableCourtSlot(startsAt) || (slots === 2 && !isBookableCourtSlot(secondStart))) {
    throw new Error("La franja seleccionada no se puede reservar.");
  }

  const club = await prisma.club.findFirstOrThrow({
    where: { ...catalunyaCatalogueWhere, id: parsed.clubId },
    select: { id: true, name: true, availableCourts: true, censusAvailableCourts: true, censusCourts: { select: censusCourtFields }, managesCourtBookings: true, publicCourtAccess: true }
  });

  if (!club.managesCourtBookings || !bookingCourts(club).some((court) => court.number === parsed.courtNumber)) {
    throw new Error("Este club no permite reservar esta pista desde la app.");
  }

  await assertCourtSlotAvailable({ clubId: club.id, startsAt, courtNumber: parsed.courtNumber });
  if (slots === 2) await assertCourtSlotAvailable({ clubId: club.id, startsAt: secondStart, courtNumber: parsed.courtNumber });
  let player: Awaited<ReturnType<typeof assertCourtBookingAllowed>>;
  try {
    player = await assertCourtBookingAllowed({ currentUserId: currentUser.id, club, startsAt });
    if (slots === 2) await assertCourtBookingAllowed({ currentUserId: currentUser.id, club, startsAt: secondStart });
  } catch (error) {
    if (error instanceof CourtBookingNotice) {
      redirect(courtBookingNoticeUrl(club.id, startsAt, error.notice));
    }
    throw error;
  }

  const adjacentReservations = await prisma.courtReservation.findMany({
    where: { userId: currentUser.id, status: "active", startsAt: { lt: new Date(endsAt.getTime() + 86400000) }, endsAt: { gt: new Date(startsAt.getTime() - 86400000) } },
    select: { startsAt: true, endsAt: true }
  });
  let chainStart = startsAt.getTime(), chainEnd = endsAt.getTime();
  for (let pass = 0; pass <= adjacentReservations.length; pass++) {
    const previousStart = chainStart, previousEnd = chainEnd;
    for (const reservation of adjacentReservations) {
      if (reservation.startsAt.getTime() <= chainEnd && reservation.endsAt.getTime() >= chainStart) {
        chainStart = Math.min(chainStart, reservation.startsAt.getTime());
        chainEnd = Math.max(chainEnd, reservation.endsAt.getTime());
      }
    }
    if (chainStart === previousStart && chainEnd === previousEnd) break;
  }
  const consecutiveMinutes = (chainEnd - chainStart) / 60_000;
  if (consecutiveMinutes > 90) {
    redirect(`/clubs/${club.id}?bookingDate=${courtDateKey(startsAt)}&bookingNotice=consecutive#reservas`);
  }
  const reservation = await prisma.courtReservation.create({
    data: {
      clubId: club.id,
      courtNumber: parsed.courtNumber,
      userId: currentUser.id,
      playerId: player?.id ?? null,
      partnerPlayerId: null,
      startsAt,
      endsAt,
      createdByUserId: currentUser.id,
      updatedByUserId: currentUser.id
    }
  });

  revalidatePath(`/clubs/${club.id}`);
  let emailUnavailable = false;
  try {
    const { locale, t } = await getDictionary();
    const result = await sendBookingTicketEmail({
      reservationId: reservation.id,
      clubName: club.name,
      courtLabel: courtLabel(reservation.courtNumber, club.censusCourts),
      startsAt: reservation.startsAt,
      endsAt: reservation.endsAt,
      email: currentUser.email,
      locale,
      t
    });
    emailUnavailable = !result.sent;
  } catch (error) {
    console.error("Failed to send court booking ticket", error);
    emailUnavailable = true;
  }
  redirect(`/bookings/${reservation.id}${emailUnavailable ? "?email=unavailable" : ""}`);
}

export async function proposeMatchAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!(await isFeatureEnabled("court_bookings"))) {
    throw new Error("La gestión de reservas no está activa.");
  }
  if (!(await isFeatureEnabled("match_proposals"))) {
    throw new Error("La propuesta de partidos no está activa.");
  }

  const parsed = matchProposalSchema.parse({
    clubId: textValue(formData.get("clubId")),
    courtNumber: textValue(formData.get("courtNumber")),
    startsAt: textValue(formData.get("startsAt")),
    type: textValue(formData.get("type")) ?? "friendly",
    confirmOverlap: formData.get("confirmOverlap") === "on"
  });
  const startsAt = new Date(parsed.startsAt);
  const endsAt = courtSlotEnd(startsAt);

  if (!isBookableCourtSlot(startsAt)) {
    throw new Error("La franja seleccionada no se puede reservar.");
  }

  const club = await prisma.club.findFirstOrThrow({
    where: { ...catalunyaCatalogueWhere, id: parsed.clubId },
    select: { id: true, availableCourts: true, censusAvailableCourts: true, censusCourts: { select: censusCourtFields }, managesCourtBookings: true, publicCourtAccess: true }
  });

  if (!club.managesCourtBookings || !bookingCourts(club).some((court) => court.number === parsed.courtNumber)) {
    throw new Error("Este club no permite reservar esta pista desde la app.");
  }

  await assertCourtSlotAvailable({ clubId: club.id, startsAt, courtNumber: parsed.courtNumber });
  let player: Awaited<ReturnType<typeof assertCourtBookingAllowed>>;
  try {
    player = await assertCourtBookingAllowed({
      currentUserId: currentUser.id,
      club,
      startsAt,
      allowOverlap: parsed.confirmOverlap
    });
  } catch (error) {
    if (error instanceof CourtBookingNotice) {
      return courtBookingNoticeUrl(club.id, startsAt, error.notice);
    }
    throw error;
  }

  if (!player) {
    throw new Error("Necesitas tener una ficha de jugador para proponer partidos.");
  }
  if (parsed.type === "competitive") {
    assertCompetitiveSkillIsDefined([player]);
  }

  await prisma.$transaction(async (tx) => {
    const reservation = await tx.courtReservation.create({
      data: {
        clubId: club.id,
        courtNumber: parsed.courtNumber,
        userId: currentUser.id,
        playerId: player.id,
        partnerPlayerId: null,
        startsAt,
        endsAt,
        createdByUserId: currentUser.id,
        updatedByUserId: currentUser.id
      }
    });

    await tx.matchProposal.create({
      data: {
        clubId: club.id,
        courtReservationId: reservation.id,
        proposerUserId: currentUser.id,
        proposerPlayerId: player.id,
        type: parsed.type
      }
    });
  });

  revalidatePath(`/clubs/${club.id}`);
  return `/clubs/${club.id}?bookingDate=${courtDateKey(startsAt)}&bookingNotice=proposed#reservas`;
}

export async function acceptMatchProposalAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!(await isFeatureEnabled("court_bookings"))) {
    throw new Error("La gestión de reservas no está activa.");
  }
  if (!(await isFeatureEnabled("match_proposals"))) {
    throw new Error("La propuesta de partidos no está activa.");
  }

  const parsed = matchProposalIdSchema.parse({
    proposalId: textValue(formData.get("proposalId")),
    clubId: textValue(formData.get("clubId"))
  });
  const proposal = await prisma.matchProposal.findFirstOrThrow({
    where: { id: parsed.proposalId, club: { is: catalunyaCatalogueWhere }, proposerPlayer: { is: { active: true, isSportsProfile: true, mergedIntoPlayerId: null } } },
    include: {
      club: { select: { id: true, name: true, active: true, managesCourtBookings: true, availableCourts: true, censusAvailableCourts: true, censusCourts: { select: censusCourtFields }, federation: { select: { active: true } }, managerUserId: true, publicCourtAccess: true } },
      courtReservation: true
    }
  });

  if (parsed.clubId !== proposal.clubId || proposal.status !== "open" || proposal.courtReservation.status !== "active" || proposal.courtReservation.startsAt <= new Date()) {
    throw new Error("La propuesta ya no está disponible.");
  }

  if (!proposal.club.active || proposal.club.federation?.active === false || !proposal.club.managesCourtBookings ||
      !bookingCourts(proposal.club).some((court) => court.number === proposal.courtReservation.courtNumber)) {
    throw new Error("El club ya no está activo para aceptar partidos.");
  }

  const player = await getBookingPlayer(currentUser.id);
  if (!player) {
    throw new Error("Necesitas tener una ficha de jugador para aceptar partidos.");
  }

  if (!player.active) {
    throw new Error("La ficha de jugador no está activa para aceptar partidos.");
  }

  if (player.id === proposal.proposerPlayerId) {
    throw new Error("No puedes aceptar tu propia propuesta.");
  }

  const canManageClub = hasRole(currentUser, "admin") || isManagerFor(currentUser, proposal.club.managerUserId);
  if (!canManageClub && !canPlayerUseClubCourts({ publicCourtAccess: proposal.club.publicCourtAccess, player, clubId: proposal.clubId })) {
    throw new Error("Solo los jugadores abonados a este club pueden aceptar esta propuesta.");
  }

  if (proposal.type === "competitive") {
    const proposer = await prisma.player.findUniqueOrThrow({
      where: { id: proposal.proposerPlayerId },
      select: { skillLevel: true, skillLevelConfirmed: true }
    });
    assertCompetitiveSkillIsDefined([proposer, player]);
    assertCompetitiveLevelsAreBalanced(Number(proposer.skillLevel), Number(player.skillLevel));
  }

  const claimed = await prisma.matchProposal.updateMany({
    where: { id: proposal.id, status: "open", acceptorPlayerId: null,
      proposerPlayer: { is: { active: true, mergedIntoPlayerId: null } },
      club: { is: { ...catalunyaCatalogueWhere, managesCourtBookings: true, closedDays: { none: { closedOn: new Date(courtDateKey(proposal.courtReservation.startsAt)) } } } },
      courtReservation: { is: { status: "active", startsAt: { gt: new Date() } } } },
    data: {
      status: "accepted",
      acceptorUserId: currentUser.id,
      acceptorPlayerId: player.id,
      acceptedAt: new Date()
    }
  });

  if (!claimed.count) throw new Error("La plaza ya no está disponible.");
  revalidatePath("/open-matches");
  revalidatePath(`/clubs/${parsed.clubId}`);
  let emailUnavailable = false;
  try {
    const { locale, t } = await getDictionary();
    const proposer = await prisma.user.findUnique({
      where: { id: proposal.proposerUserId },
      select: { email: true, emailVerified: true }
    });
    const recipients = [currentUser.email, ...(proposer?.emailVerified && proposer.email ? [proposer.email] : [])];
    const results = await Promise.allSettled(recipients.map((email) => sendBookingTicketEmail({
      reservationId: proposal.courtReservation.id,
      clubName: proposal.club.name,
      courtLabel: courtLabel(proposal.courtReservation.courtNumber, proposal.club.censusCourts),
      startsAt: proposal.courtReservation.startsAt,
      endsAt: proposal.courtReservation.endsAt,
      email,
      locale,
      t
    })));
    emailUnavailable = results[0].status === "rejected" || (results[0].status === "fulfilled" && !results[0].value.sent);
    for (const result of results) {
      if (result.status === "rejected") console.error("Failed to send accepted match booking ticket", result.reason);
    }
  } catch (error) {
    console.error("Failed to prepare accepted match booking ticket", error);
    emailUnavailable = true;
  }
  redirect(`/bookings/${proposal.courtReservation.id}${emailUnavailable ? "?email=unavailable" : ""}`);
}

export async function cancelMatchProposalAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!(await isFeatureEnabled("court_bookings"))) {
    throw new Error("La gestión de reservas no está activa.");
  }
  if (!(await isFeatureEnabled("match_proposals"))) {
    throw new Error("La propuesta de partidos no está activa.");
  }

  const parsed = matchProposalIdSchema.parse({
    proposalId: textValue(formData.get("proposalId")),
    clubId: textValue(formData.get("clubId"))
  });
  const proposal = await prisma.matchProposal.findUniqueOrThrow({
    where: { id: parsed.proposalId },
    include: { club: true, courtReservation: true }
  });
  const isAdmin = hasRole(currentUser, "admin");
  const canManageClub = isManagerFor(currentUser, proposal.club.managerUserId);

  if (!isAdmin && !canManageClub && proposal.proposerUserId !== currentUser.id) {
    throw new Error("No puedes cancelar esta propuesta.");
  }

  await prisma.$transaction([
    prisma.matchProposal.update({
      where: { id: proposal.id },
      data: {
        status: "cancelled",
        cancelledAt: new Date(),
        cancelledByUserId: currentUser.id
      }
    }),
    prisma.courtReservation.update({
      where: { id: proposal.courtReservationId },
      data: {
        status: "cancelled",
        cancelledAt: new Date(),
        cancelledByUserId: currentUser.id,
        updatedByUserId: currentUser.id
      }
    })
  ]);

  revalidatePath(`/clubs/${parsed.clubId}`);
}

export async function completeMatchProposalAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!(await isFeatureEnabled("court_bookings"))) {
    throw new Error("La gestión de reservas no está activa.");
  }
  if (!(await isFeatureEnabled("match_proposals"))) {
    throw new Error("La propuesta de partidos no está activa.");
  }

  const parsed = completeMatchProposalSchema.parse({
    proposalId: textValue(formData.get("proposalId")),
    clubId: textValue(formData.get("clubId")),
    matchScore: textValue(formData.get("matchScore"))
  });
  const proposal = await prisma.matchProposal.findUniqueOrThrow({
    where: { id: parsed.proposalId },
    include: {
      club: true,
      proposerPlayer: true,
      acceptorPlayer: true,
      courtReservation: true
    }
  });
  const isAdmin = hasRole(currentUser, "admin");
  const canManageClub = isManagerFor(currentUser, proposal.club.managerUserId);
  const isParticipant = proposal.proposerUserId === currentUser.id || proposal.acceptorUserId === currentUser.id;

  if (!isAdmin && !canManageClub && !isParticipant) {
    throw new Error("No puedes informar este resultado.");
  }

  if (proposal.status !== "accepted" || !proposal.acceptorPlayer) {
    throw new Error("Solo se pueden cerrar propuestas aceptadas.");
  }
  const acceptorPlayerId = proposal.acceptorPlayerId;
  if (!acceptorPlayerId) {
    throw new Error("La propuesta no tiene jugador aceptante.");
  }

  const { sets, homeSets, awaySets } = parseSetScores(formData, 5);
  const calculatedScore = `${homeSets}-${awaySets}`;
  if (parsed.matchScore !== calculatedScore) {
    throw new Error("El resultado final seleccionado no coincide con los sets informados.");
  }
  const winnerPlayerId = homeSets > awaySets ? proposal.proposerPlayerId : proposal.acceptorPlayerId;
  const scoreSummary = scoreSummaryFromSets(homeSets, awaySets, sets);

  const proposerBefore = Number(proposal.proposerPlayer.skillLevel);
  const acceptorBefore = Number(proposal.acceptorPlayer.skillLevel);
  const proposerWins = winnerPlayerId === proposal.proposerPlayerId;
  if (proposal.type === "competitive") {
    assertCompetitiveSkillIsDefined([proposal.proposerPlayer, proposal.acceptorPlayer]);
    assertCompetitiveLevelsAreBalanced(proposerBefore, acceptorBefore);
  }
  const proposerAfter = proposal.type === "competitive"
    ? nextSkillLevel(proposerBefore, acceptorBefore, proposal.proposerPlayer.skillReliability, proposerWins ? 1 : 0)
    : proposerBefore;
  const acceptorAfter = proposal.type === "competitive"
    ? nextSkillLevel(acceptorBefore, proposerBefore, proposal.acceptorPlayer.skillReliability, proposerWins ? 0 : 1)
    : acceptorBefore;

  await prisma.$transaction([
    prisma.matchProposal.update({
      where: { id: proposal.id },
      data: {
        status: "completed",
        winnerPlayerId,
        scoreSummary,
        proposerLevelBefore: proposerBefore,
        proposerLevelAfter: proposerAfter,
        acceptorLevelBefore: acceptorBefore,
        acceptorLevelAfter: acceptorAfter,
        completedAt: new Date(),
        completedByUserId: currentUser.id
      }
    }),
    prisma.player.update({
      where: { id: proposal.proposerPlayerId },
      data: {
        skillLevel: proposerAfter,
        skillReliability: proposal.type === "competitive" ? { increment: 1 } : undefined
      }
    }),
    prisma.player.update({
      where: { id: acceptorPlayerId },
      data: {
        skillLevel: acceptorAfter,
        skillReliability: proposal.type === "competitive" ? { increment: 1 } : undefined
      }
    })
  ]);

  revalidatePath(`/clubs/${parsed.clubId}`);
  revalidatePath(`/players/${proposal.proposerPlayerId}`);
  if (proposal.acceptorPlayerId) revalidatePath(`/players/${proposal.acceptorPlayerId}`);
  revalidatePath("/results");
}

export async function cancelCourtReservationAction(formData: FormData) {
  const currentUser = await requireUser();
  if (!(await isFeatureEnabled("court_bookings"))) {
    throw new Error("La gestión de reservas no está activa.");
  }

  const parsed = cancelCourtReservationSchema.parse({
    reservationId: textValue(formData.get("reservationId")),
    clubId: textValue(formData.get("clubId"))
  });
  const reservation = await prisma.courtReservation.findUniqueOrThrow({
    where: { id: parsed.reservationId },
    include: { club: true, matchProposal: true }
  });
  const isAdmin = hasRole(currentUser, "admin");
  const canManageClub = isManagerFor(currentUser, reservation.club.managerUserId);

  if (!isAdmin && !canManageClub && reservation.userId !== currentUser.id) {
    throw new Error("No puedes cancelar esta reserva.");
  }

  await prisma.$transaction([
    prisma.courtReservation.update({
      where: { id: reservation.id },
      data: {
        status: "cancelled",
        cancelledAt: new Date(),
        cancelledByUserId: currentUser.id,
        updatedByUserId: currentUser.id
      }
    }),
    ...(reservation.matchProposal
      ? [
          prisma.matchProposal.update({
            where: { id: reservation.matchProposal.id },
            data: {
              status: "cancelled" as const,
              cancelledAt: new Date(),
              cancelledByUserId: currentUser.id
            }
          })
        ]
      : [])
  ]);

  revalidatePath(`/clubs/${parsed.clubId}`);
}

export async function saveMatchResultAction(formData: FormData) {
  if (!(await isFeatureEnabled("player_result_entry"))) {
    throw new Error("La introducción de resultados por jugadores no está activa.");
  }
  const currentUser = await requireUser();
  const parsed = matchResultSchema.parse({
    matchId: textValue(formData.get("matchId"))
  });

  await assertCanEditMatchResult(parsed.matchId, currentUser);

  const match = await prisma.match.findUniqueOrThrow({
    where: { id: parsed.matchId },
    select: {
      id: true,
      competitionId: true,
      homePlayerId: true,
      awayPlayerId: true,
      competition: { select: { bestOfSets: true } }
    }
  });

  const { sets, homeSets, awaySets } = parseSetScores(formData, match.competition.bestOfSets);
  const winnerPlayerId = homeSets > awaySets ? match.homePlayerId : match.awayPlayerId;

  await prisma.$transaction([
    prisma.matchSet.deleteMany({ where: { matchId: match.id } }),
    prisma.match.update({
      where: { id: match.id },
      data: {
        status: "played",
        playedAt: new Date(),
        winnerPlayerId
      }
    }),
    prisma.matchSet.createMany({
      data: sets.map((set) => ({ ...set, matchId: match.id }))
    })
  ]);

  await advanceTournamentResult(match.id, winnerPlayerId);

  revalidatePath(`/leagues/${match.competitionId}`);
  revalidatePath("/agenda");
  revalidatePath("/results");
  revalidatePath(`/leagues/${match.competitionId}/edit`);
  revalidatePath(`/tournaments/${match.competitionId}`);
  revalidatePath(`/tournaments/${match.competitionId}/edit`);
}

export async function removePlayerFromClubAction(formData: FormData) {
  const currentUser = await requireUser();
  const isAdmin = hasRole(currentUser, "admin");
  const parsed = removeClubPlayerSchema.parse({
    membershipId: textValue(formData.get("membershipId")),
    clubId: textValue(formData.get("clubId"))
  });
  const membership = await prisma.playerClubMembership.findUniqueOrThrow({
    where: { id: parsed.membershipId },
    include: { club: true }
  });

  if (membership.clubId !== parsed.clubId) {
    throw new Error("La pertenencia no corresponde a este club.");
  }

  if (!isAdmin && !isManagerFor(currentUser, membership.club.managerUserId)) {
    throw new Error("Solo puedes dar de baja jugadores de tu club.");
  }

  await prisma.playerClubMembership.update({
    where: { id: membership.id },
    data: { toDate: new Date() }
  });

  revalidatePath(`/clubs/${parsed.clubId}`);
  revalidatePath(`/clubs/${parsed.clubId}/edit`);
}
