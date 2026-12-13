import Link from "next/link";
import { notFound } from "next/navigation";
import {
  acceptMatchProposalAction,
  cancelCourtReservationAction,
  cancelMatchProposalAction,
  reviewClubJoinRequestAction
} from "@/app/admin/actions";
import { Navigation } from "@/app/navigation";
import { MatchProposalResultForm } from "@/app/match-proposal-result-form";
import { ClubLeagueStandings } from "./club-league-standings";
import { ClubCrest } from "@/src/components/club-crest";
import { CourtGallery } from "@/src/components/court-gallery";
import { bookingCourts, courtLabel, courtPhotos } from "@/src/lib/court-catalogue";
import { getBookingPlayer } from "@/src/lib/booking-player";
import { RankingCodeBadge } from "@/src/components/ranking-code-picker";
import { autonomousCommunityForClub } from "@/src/lib/autonomous-communities";
import { getCurrentUser, isManagerFor } from "@/src/lib/auth";
import { clubMapUrl } from "@/src/lib/club-map";
import { isClubEffectivelyActive } from "@/src/lib/entity-activity";
import {
  addDaysToCourtDateKey,
  courtBookingUrl,
  courtDateKey,
  courtLocalDateTimeToUtc,
  courtSlots,
  courtWeekStart,
  formatCourtBookingDay,
  formatCourtBookingTime,
  overlapsCourtSlot
} from "@/src/lib/court-booking-time";
import { getFeatureSettings } from "@/src/lib/features";
import { getDictionary } from "@/src/lib/i18n";
import { prisma } from "@/src/lib/prisma";
import { formatClubManagerName } from "@/src/lib/names";

export const dynamic = "force-dynamic";

type ClubMembership = NonNullable<Awaited<ReturnType<typeof getClub>>>["memberships"][number];
type Dictionary = Awaited<ReturnType<typeof getDictionary>>["t"];

async function getClub(id: string) {
  return prisma.club.findUnique({
    where: { id },
    select: {
      id: true, name: true, active: true, managerUserId: true, logoUrl: true, websiteUrl: true,
      city: true, province: true, address: true, postalCode: true, latitude: true, longitude: true,
      publicCourtAccess: true, managesCourtBookings: true, availableCourts: true, censusAvailableCourts: true, courtPhotos: true,
      federation: { select: { active: true, code: true, ranking: { select: { code: true } } } },
      manager: { select: { displayName: true } },
      managerPlayer: { select: { firstName: true, lastName: true } },
      censusCourts: { orderBy: { sourceId: "asc" } },
      teams: {
        include: { rosters: { include: { player: true }, orderBy: [{ rosterOrder: "asc" }, { playerNameAtThatTime: "asc" }] } },
        orderBy: [{ name: "asc" }]
      },
      memberships: {
        include: { player: true, season: true },
        orderBy: [
          { season: { startsAt: "desc" } },
          { player: { lastName: "asc" } },
          { player: { firstName: "asc" } }
        ]
      },
      joinRequests: {
        where: { status: "pending" },
        include: {
          player: { select: { firstName: true, lastName: true } },
          season: true
        },
        orderBy: [{ requestedAt: "asc" }]
      },
      closedDays: true
    }
  });
}

function weekStart(date = new Date()) {
  return courtWeekStart(date);
}

function addDays(date: Date, days: number) {
  return courtLocalDateTimeToUtc(addDaysToCourtDateKey(courtDateKey(date), days));
}

function formatDay(date: Date, locale: string) {
  return formatCourtBookingDay(date, locale);
}

function dateKey(date: Date) {
  return courtDateKey(date);
}

function dateFromKey(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = courtLocalDateTimeToUtc(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function clampDate(date: Date, start: Date, endExclusive: Date) {
  if (date < start) return start;
  if (date >= endExclusive) return addDays(endExclusive, -1);
  return date;
}

function formatTime(date: Date) {
  return formatCourtBookingTime(date);
}

function playerName(player: { firstName: string; lastName: string }) {
  return `${player.firstName} ${player.lastName}`;
}

function skillLevelLabel(player: { skillLevel: unknown; skillLevelConfirmed: boolean }, t: Dictionary) {
  return player.skillLevelConfirmed ? `${t.skillLevel}: ${Number(player.skillLevel).toFixed(2)}` : `${t.skillLevel}: ${t.skillLevelUndefined}`;
}

function groupMembershipsBySeason(memberships: ClubMembership[]) {
  return memberships.reduce<Array<{ seasonId: string; seasonName: string; startsAt: Date | null; memberships: ClubMembership[] }>>((groups, membership) => {
    const group = groups.find((item) => item.seasonId === membership.seasonId);
    if (group) {
      group.memberships.push(membership);
    } else {
      groups.push({
        seasonId: membership.seasonId,
        seasonName: membership.season.name,
        startsAt: membership.season.startsAt,
        memberships: [membership]
      });
    }
    return groups;
  }, []);
}

function websiteHref(value: string) {
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

function websiteLabel(value: string) {
  try {
    return new URL(websiteHref(value)).hostname.replace(/^www\./i, "");
  } catch {
    return value.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  }
}

export default async function ClubDetailPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ bookingDate?: string; bookingNotice?: string; joinReviewed?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const [club, currentUser, features] = await Promise.all([
    getClub(id),
    getCurrentUser(),
    getFeatureSettings()
  ]);
  const { locale, t } = await getDictionary();

  if (!club) notFound();

  const isAdmin = Boolean(currentUser?.roles.some((role) => role.role === "admin"));
  const canEdit = isAdmin || isManagerFor(currentUser, club.managerUserId);
  if (!isClubEffectivelyActive(club) && !canEdit) notFound();
  const privateContact = canEdit ? await prisma.club.findUnique({ where: { id }, select: { phone: true } }) : null;
  const membershipsBySeason = groupMembershipsBySeason(club.memberships);
  const mapUrl = features.club_maps ? clubMapUrl(club) : null;
  const community = autonomousCommunityForClub(club);
  const courts = bookingCourts(club);
  const showBookings = features.court_bookings && isClubEffectivelyActive(club) && club.managesCourtBookings && courts.length > 0;
  const showMatchProposals = showBookings && features.match_proposals;
  const currentPlayer = currentUser ? await getBookingPlayer(currentUser.id) : null;
  const canUseClubCourts = isClubEffectivelyActive(club) && Boolean(currentPlayer?.active) &&
    (club.publicCourtAccess || Boolean(currentPlayer?.memberships.some((membership) => membership.clubId === club.id)));
  const bookingStart = weekStart();
  const bookingEnd = addDays(bookingStart, 14);
  const requestedBookingDate = dateFromKey(query?.bookingDate);
  const selectedBookingDate = courtLocalDateTimeToUtc(dateKey(clampDate(requestedBookingDate ?? new Date(), bookingStart, bookingEnd)));
  const selectedBookingDateEnd = addDays(selectedBookingDate, 1);
  const selectedBookingDateKey = dateKey(selectedBookingDate);
  const previousBookingDate = selectedBookingDate > bookingStart ? dateKey(addDays(selectedBookingDate, -1)) : null;
  const nextBookingDate = addDays(selectedBookingDate, 1) < bookingEnd ? dateKey(addDays(selectedBookingDate, 1)) : null;
  const reservations = showBookings
    ? await prisma.courtReservation.findMany({
          where: {
            clubId: club.id,
            status: "active",
            startsAt: { gte: bookingStart, lt: bookingEnd }
          },
          include: {
            user: true,
            player: true,
            partnerPlayer: true,
            matchProposal: {
              include: {
                proposerPlayer: true,
                acceptorPlayer: true,
                winnerPlayer: true
              }
            }
          },
          orderBy: [{ startsAt: "asc" }, { courtNumber: "asc" }]
        })
    : [];
  const closedDayKeys = new Set(club.closedDays.map((day) => day.closedOn.toISOString().slice(0, 10)));
  const selectedDayUserReservationCount = currentUser
    ? await prisma.courtReservation.count({
        where: {
          userId: currentUser.id,
          status: "active",
          startsAt: { gte: selectedBookingDate, lt: selectedBookingDateEnd }
        }
      })
    : 0;
  const selectedDayReservations = reservations.filter((reservation) =>
    reservation.startsAt >= selectedBookingDate && reservation.startsAt < selectedBookingDateEnd
  );
  const matchProposals = showMatchProposals
    ? await prisma.matchProposal.findMany({
        where: {
          clubId: club.id,
          status: { in: ["open", "accepted"] },
          courtReservation: {
            status: "active",
            startsAt: { gte: new Date(), lt: bookingEnd }
          }
        },
        include: {
          courtReservation: true,
          proposerPlayer: true,
          acceptorPlayer: true
        },
        orderBy: [{ courtReservation: { startsAt: "asc" } }]
      })
    : [];
  const slots = courtSlots.map((slot) => ({ ...slot, startsAt: courtLocalDateTimeToUtc(selectedBookingDateKey, slot.hour, slot.minute) }));
  const now = new Date();
  const localLeagues = features.leagues ? await prisma.competition.findMany({
    where: {
      hostClubId: club.id,
      type: { in: ["individual_league", "team_league"] }
    },
    select: { id: true, name: true, type: true, status: true, startsAt: true, endsAt: true },
    orderBy: [{ startsAt: "desc" }, { name: "asc" }]
  }) : [];
  const activeClubLeagues = localLeagues.filter((league) =>
    league.status !== "cancelled" && league.status !== "closed" &&
    Boolean(league.startsAt && league.startsAt <= now) &&
    (!league.endsAt || league.endsAt >= now)
  );

  return (
    <main className="app-shell">
      <Navigation />
      <section className="detail-header">
        <div className="detail-title-with-crest">
          <ClubCrest logoUrl={club.logoUrl} clubName={club.name} size="large" />
          <div>
            <p className="eyebrow">{t.club}</p>
            <h1>{club.name}</h1>
          </div>
        </div>
        <div className="heading-actions">
          {showBookings ? <Link className="primary-link" href="#reservas">{t.bookCourt}</Link> : null}
          {canEdit ? <Link className="secondary-link" href={`/clubs/${club.id}/edit`}>{t.edit}</Link> : null}
        </div>
      </section>
      <section className="detail-grid">
        {query?.joinReviewed === "1" ? (
          <p className="success-message full-width" role="status">{t.clubJoinRequestReviewed}</p>
        ) : null}
        <div className="club-visual-summary full-width">
          <CourtGallery photos={courtPhotos(club.courtPhotos)} previous={t.previousPhoto} next={t.nextPhoto} />
        </div>
        <article className="list-panel club-detail-panel full-width">
          <h2>{t.clubDetails}</h2>
          <div className={mapUrl ? "club-detail-content has-map" : "club-detail-content"}>
            <div className="club-detail-data">
              {community ? <div className="club-detail-community-flag"><RankingCodeBadge code={community.code} /></div> : null}
              <div className="club-location-lines">
                <p>{club.city ?? t.notProvidedFemale}</p>
                <p>{club.address ?? t.notProvidedFemale}</p>
                <p>
                  {club.postalCode ?? t.notProvided}
                  {club.province ? ` (${club.province})` : ""}
                </p>
              </div>
              <p>
                <strong>{t.website}:</strong>{" "}
                {club.websiteUrl
                  ? <a href={websiteHref(club.websiteUrl)} rel="noreferrer" target="_blank">{websiteLabel(club.websiteUrl)}</a>
                  : t.notProvidedFemale}
              </p>
              {privateContact ? <p><strong>{t.clubPhone}:</strong> {privateContact.phone ?? t.notProvided}</p> : null}
              <p><strong>{t.assignedManager}:</strong> {formatClubManagerName(club.managerPlayer, club.manager) ?? (club.managerUserId ? t.notProvided : t.noManager)}</p>
              <p><strong>{t.availableCourts}:</strong> {club.censusAvailableCourts ?? club.availableCourts}</p>
              <p><strong>{t.courtAccess}:</strong> {club.publicCourtAccess ? t.publicCourtAccess : t.membersOnlyCourtAccess}</p>
            </div>
            {mapUrl ? (
              <iframe
                className="club-map"
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
                src={mapUrl}
                title={`${club.name} · ${t.location}`}
              />
            ) : null}
          </div>
        </article>
        {showBookings ? (
          <article className="list-panel full-width" id="reservas">
            <h2>{t.courtBookings}</h2>
            {!currentUser ? <p className="warning-box">{t.signInToBookCourt}</p> : null}
            {currentUser && !canUseClubCourts ? <p className="warning-box">{t.membersOnlyBookingWarning}</p> : null}
            {showMatchProposals && currentPlayer && !currentPlayer.skillLevelConfirmed ? <p className="warning-box">{t.skillQuestionnaireCompetitiveWarning}</p> : null}
            {selectedDayUserReservationCount >= 3 || query?.bookingNotice === "limit" ? <p className="warning-box">{t.activeCourtReservationWarning}</p> : null}
            {query?.bookingNotice === "overlap" ? <p className="warning-box">{t.courtBookingOverlapWarning}</p> : null}
            {query?.bookingNotice === "unavailable" ? <p className="warning-box" role="alert">{t.bookingSlotUnavailable}</p> : null}
            {query?.bookingNotice === "bookingFailed" ? <p className="warning-box" role="alert">{t.bookingFailed}</p> : null}
            {query?.bookingNotice === "consecutive" ? <p className="warning-box" role="alert">{t.maxConsecutiveSlots}</p> : null}
            {query?.bookingNotice === "proposed" ? <p className="success-message" role="status">{t.proposalCreated}</p> : null}
            {query?.bookingNotice === "proposalFailed" ? <p className="warning-box" role="alert">{t.proposalFailed}</p> : null}
            <div className="court-date-strip">
              {Array.from({ length: 14 }, (_, offset) => addDays(bookingStart, offset)).filter(day => dateKey(day) >= dateKey(new Date())).map(day => {
                const key = dateKey(day);
                return <Link key={key} href={`/clubs/${club.id}?bookingDate=${key}#reservas`} aria-label={formatDay(day, locale)} aria-current={query?.bookingDate && key === selectedBookingDateKey ? "date" : undefined}>
                  <span>{day.toLocaleDateString(locale, { weekday: "short", timeZone: "Europe/Madrid" })}</span>
                  <strong>{day.toLocaleDateString(locale, { day: "numeric", timeZone: "Europe/Madrid" })}</strong>
                  <small>{day.toLocaleDateString(locale, { month: "short", timeZone: "Europe/Madrid" })}</small>
                </Link>;
              })}
            </div>
            {query?.bookingDate ? <>
            <div className="court-booking-toolbar">
              {previousBookingDate ? (
                <Link aria-label={t.previousDay} className="court-booking-arrow" href={`/clubs/${club.id}?bookingDate=${previousBookingDate}#reservas`}>‹</Link>
              ) : <span className="court-booking-arrow is-disabled">‹</span>}
              <div className="court-date-label">
                {formatDay(selectedBookingDate, locale)}
              </div>
              {nextBookingDate ? (
                <Link aria-label={t.nextDay} className="court-booking-arrow" href={`/clubs/${club.id}?bookingDate=${nextBookingDate}#reservas`}>›</Link>
              ) : <span className="court-booking-arrow is-disabled">›</span>}
            </div>
            <div className="court-booking-scroll">
              <table className="court-booking-table is-compact">
                <thead>
                  <tr>
                    <th>{t.time}</th>
                    {courts.map((court) => (
                      <th key={court.number}>{t.court} {court.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {slots.map((slot) => (
                    <tr key={slot.time}>
                      <th>{slot.time}</th>
                      {courts.map((court) => {
                        const { startsAt } = slot;
                        const reservation = selectedDayReservations.find((item) => item.courtNumber === court.number && overlapsCourtSlot(item, startsAt));
                        const isPast = startsAt < now;
                        const isClosed = closedDayKeys.has(selectedBookingDateKey);
                        const canBook = currentUser && canUseClubCourts && !reservation && !isPast && !isClosed && selectedDayUserReservationCount < 3;
                        const proposal = showMatchProposals ? reservation?.matchProposal : null;
                        const canAcceptProposal = proposal?.status === "open" && isClubEffectivelyActive(club) && currentPlayer?.active && (canUseClubCourts || canEdit) && proposal.proposerPlayerId !== currentPlayer.id &&
                          (proposal.type !== "competitive" || (currentPlayer.skillLevelConfirmed && proposal.proposerPlayer.skillLevelConfirmed && Math.abs(Number(currentPlayer.skillLevel) - Number(proposal.proposerPlayer.skillLevel)) <= 2));
                        const canProposeCompetitive = currentPlayer?.skillLevelConfirmed;
                        const canReleaseSlot = reservation && (proposal
                          ? canEdit || proposal.proposerUserId === currentUser?.id
                          : reservation.userId === currentUser?.id || canEdit);

                        return (
                          <td className={reservation ? "reserved-slot" : isClosed || isPast ? "unavailable-slot" : "available-slot"} key={court.number}>
                            {reservation ? (
                              <div className="slot-reservation">
                                <strong>{proposal ? t.matchProposalReserved : t.reserved.toUpperCase()}</strong>
                                {proposal ? (
                                  <>
                                    <span>{proposal.type === "competitive" ? t.competitiveMatch : t.friendlyMatch}</span>
                                    <span>{playerName(proposal.proposerPlayer)}</span>
                                    {proposal.type === "competitive" ? <span>{skillLevelLabel(proposal.proposerPlayer, t)}</span> : null}
                                    {proposal.acceptorPlayer ? <span>{playerName(proposal.acceptorPlayer)}</span> : null}
                                    {canAcceptProposal ? (
                                      <form action={acceptMatchProposalAction}>
                                        <input type="hidden" name="proposalId" value={proposal.id} />
                                        <input type="hidden" name="clubId" value={club.id} />
                                        <button type="submit">{t.acceptMatchProposal}</button>
                                      </form>
                                    ) : null}
                                  </>
                                ) : null}
                                {currentUser && (reservation.userId === currentUser.id || proposal?.acceptorUserId === currentUser.id) && (!proposal || proposal.status === "accepted") ? (
                                  <Link className="court-booking-ticket-link" href={`/bookings/${reservation.id}`}>{t.openBookingTicket}</Link>
                                ) : null}
                                {canReleaseSlot ? (
                                  <form action={proposal ? cancelMatchProposalAction : cancelCourtReservationAction}>
                                    {proposal ? (
                                      <input type="hidden" name="proposalId" value={proposal.id} />
                                    ) : (
                                      <input type="hidden" name="reservationId" value={reservation.id} />
                                    )}
                                    <input type="hidden" name="clubId" value={club.id} />
                                    <button type="submit">{t.releaseCourt}</button>
                                  </form>
                                ) : null}
                              </div>
                            ) : isClosed ? (
                              <span>{t.closed}</span>
                            ) : canBook ? (
                              <details className="slot-booking-details">
                                <summary>{formatTime(startsAt)}</summary>
                                <Link className="court-booking-confirm-link" href={courtBookingUrl(club.id, selectedBookingDateKey, slot, court.number)}>{t.bookCourt}</Link>
                                {showMatchProposals && currentPlayer ? (
                                  <form className="slot-booking-form" action="/open-matches/propose" method="post">
                                    <input type="hidden" name="clubId" value={club.id} />
                                    <input type="hidden" name="courtNumber" value={court.number} />
                                    <input type="hidden" name="startsAt" value={startsAt.toISOString()} />
                                    <select name="type" defaultValue="friendly" aria-label={t.matchType}>
                                      <option value="friendly">{t.friendlyMatch}</option>
                                      {canProposeCompetitive ? <option value="competitive">{t.competitiveMatch}</option> : null}
                                    </select>
                                    {query?.bookingNotice === "overlap" ? (
                                      <label className="check-line">
                                        <input name="confirmOverlap" type="checkbox" required /> {t.confirmCourtBookingOverlap}
                                      </label>
                                    ) : null}
                                    <button type="submit">{t.proposeMatch}</button>
                                  </form>
                                ) : null}
                              </details>
                            ) : !currentUser && !isPast ? (
                              <Link href={courtBookingUrl(club.id, selectedBookingDateKey, slot, court.number)}>{slot.time}</Link>
                            ) : (
                              <span>{formatTime(startsAt)}</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </> : null}
            {showMatchProposals ? (
              <section className="match-proposal-list">
                <h3>{t.matchProposals}</h3>
                {matchProposals.length ? matchProposals.map((proposal) => {
                  const canAcceptProposal = proposal.status === "open" && currentPlayer && (canUseClubCourts || canEdit) && proposal.proposerPlayerId !== currentPlayer.id &&
                    (proposal.type !== "competitive" || (currentPlayer.skillLevelConfirmed && Math.abs(Number(currentPlayer.skillLevel) - Number(proposal.proposerPlayer.skillLevel)) <= 2));
                  const canCompleteProposal = canEdit || proposal.proposerUserId === currentUser?.id || proposal.acceptorUserId === currentUser?.id;
                  const canCancelProposal = canEdit || proposal.proposerUserId === currentUser?.id;
                  return (
                    <article className="row-card match-proposal-row" key={proposal.id}>
                      <div>
                        <strong>{formatDay(proposal.courtReservation.startsAt, locale)} · {formatTime(proposal.courtReservation.startsAt)}</strong>
                        <span>{t.court} {courtLabel(proposal.courtReservation.courtNumber, club.censusCourts)} · {proposal.type === "competitive" ? t.competitiveMatch : t.friendlyMatch}</span>
                        <span>{t.proposer}: {playerName(proposal.proposerPlayer)}</span>
                        {proposal.type === "competitive" ? <span>{skillLevelLabel(proposal.proposerPlayer, t)}</span> : null}
                        <span>{proposal.acceptorPlayer ? `${t.acceptedBy}: ${playerName(proposal.acceptorPlayer)}` : t.openMatchProposal}</span>
                      </div>
                      {canAcceptProposal ? (
                        <form action={acceptMatchProposalAction}>
                          <input type="hidden" name="proposalId" value={proposal.id} />
                          <input type="hidden" name="clubId" value={club.id} />
                          <button type="submit">{t.acceptMatchProposal}</button>
                        </form>
                      ) : null}
                      {proposal.status === "accepted" && canCompleteProposal ? (
                        <MatchProposalResultForm clubId={club.id} proposal={proposal} t={t} />
                      ) : null}
                      {canCancelProposal ? (
                        <form action={cancelMatchProposalAction}>
                          <input type="hidden" name="proposalId" value={proposal.id} />
                          <input type="hidden" name="clubId" value={club.id} />
                          <button type="submit">{t.cancelMatchProposal}</button>
                        </form>
                      ) : null}
                    </article>
                  );
                }) : <p className="muted">{t.noMatchProposals}</p>}
              </section>
            ) : null}
          </article>
        ) : null}
        {features.court_bookings && canEdit && !showBookings ? (
          <article className="list-panel full-width">
            <h2>{t.courtBookings}</h2>
            <p className="warning-box">
              {club.availableCourts > 0 ? t.courtBookingsDisabledHint : t.courtBookingsNoCourtsHint}
            </p>
            <Link className="secondary-link" href={`/clubs/${club.id}/edit`}>{t.editClub}</Link>
          </article>
        ) : null}
        {canEdit ? (
          <article className="list-panel full-width">
            <h2>{t.clubJoinRequests}</h2>
            {club.joinRequests.length ? club.joinRequests.map((request) => (
              <div className="row-card" key={request.id}>
                <div>
                  <strong>
                    <Link href={`/players/${request.playerId}`}>{request.player.lastName}, {request.player.firstName}</Link>
                  </strong>
                  {request.season ? <p className="muted">{request.season.name}</p> : null}
                </div>
                <div className="row-actions">
                  <form action={reviewClubJoinRequestAction}>
                    <input type="hidden" name="requestId" value={request.id} />
                    <input type="hidden" name="action" value="accept" />
                    <button type="submit">{t.accept}</button>
                  </form>
                  <form action={reviewClubJoinRequestAction}>
                    <input type="hidden" name="requestId" value={request.id} />
                    <input type="hidden" name="action" value="reject" />
                    <button className="secondary-button" type="submit">{t.reject}</button>
                  </form>
                </div>
              </div>
            )) : <p className="muted">{t.noClubJoinRequests}</p>}
          </article>
        ) : null}
        {localLeagues.length ? (
          <section className="club-local-leagues full-width" aria-label={t.clubLeagueStandings}>
            <h2>{t.clubLeagueStandings}</h2>
            {activeClubLeagues.map((league) => <ClubLeagueStandings key={league.id} league={league} />)}
            {!activeClubLeagues.length ? <p className="muted">{t.noActiveClubLeagues}</p> : null}
          </section>
        ) : null}
        <article className="list-panel club-teams-panel">
          <h2>{t.teams}</h2>
          {club.teams.map((team) => (
            <p key={team.id}>
              <Link href={`/teams/${team.id}`}>{team.name}</Link> · {team.rosters.length} {t.players.toLowerCase()}
            </p>
          ))}
        </article>
        <article className="list-panel">
          <h2>{t.clubPlayers}</h2>
          {membershipsBySeason.map((group) => (
            <div className="standing-block" key={group.seasonId}>
              <h3>{group.seasonName}</h3>
              {group.memberships.map((membership) => (
                <p key={membership.id}>
                  <Link href={`/players/${membership.playerId}`}>{membership.player.lastName}, {membership.player.firstName}</Link>
                </p>
              ))}
            </div>
          ))}
        </article>
      </section>
    </main>
  );
}
