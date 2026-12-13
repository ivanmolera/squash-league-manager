import Link from "next/link";
import { CalendarClock, Handshake, Map as MapIcon, MapPin, Plus, Search, UserRoundPlus } from "lucide-react";
import { ClubDirectoryMap } from "@/app/admin/clubs/club-directory-map";
import { Navigation } from "@/app/navigation";
import { getCurrentUser } from "@/src/lib/auth";
import { getBookingPlayer } from "@/src/lib/booking-player";
import { bookingCourts, censusCourtFields, courtLabel, courtPhotos } from "@/src/lib/court-catalogue";
import { courtDateKey, formatCourtBookingDay, formatCourtBookingTime } from "@/src/lib/court-booking-time";
import { catalunyaCatalogueWhere } from "@/src/lib/entity-activity";
import { getFeatureSettings, requireFeature } from "@/src/lib/features";
import { getDictionary } from "@/src/lib/i18n";
import { canJoinOpenMatch, visibleMatchClubs } from "@/src/lib/open-matches";
import { prisma } from "@/src/lib/prisma";
import { joinOpenMatch } from "./actions";
import { ClubPicker } from "./club-picker";

export const dynamic = "force-dynamic";
type Filters = { city?: string; type?: string; date?: string; map?: string; create?: string; notice?: string };

export default async function OpenMatches({ searchParams }: { searchParams: Promise<Filters> }) {
  await Promise.all([requireFeature("match_proposals"), requireFeature("court_bookings")]);
  const [query, user, { locale, t }, features] = await Promise.all([searchParams, getCurrentUser(), getDictionary(), getFeatureSettings()]);
  const now = new Date();
  const player = user ? await getBookingPlayer(user.id, now) : null;
  const clubs = (await prisma.club.findMany({
    where: { AND: [catalunyaCatalogueWhere, visibleMatchClubs(player)], managesCourtBookings: true, availableCourts: { gt: 0 } },
    select: { id: true, name: true, city: true, availableCourts: true, censusAvailableCourts: true, censusCourts: { select: censusCourtFields },
      closedDays: { where: { closedOn: { gte: new Date(courtDateKey(now)) } }, select: { closedOn: true } },
      courtPhotos: true, latitude: true, longitude: true },
    orderBy: [{ city: "asc" }, { name: "asc" }]
  })).filter(c => bookingCourts(c).length);
  const cities = [...new Set(clubs.flatMap(c => c.city ? [c.city] : []))].sort((a, b) => a.localeCompare(b, locale));
  const type = query.type === "friendly" || query.type === "competitive" ? query.type : undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(query.date ?? "") ? query.date : undefined;
  const clubMap = new Map(clubs.filter(c => !query.city || c.city === query.city).map(c => [c.id, c]));
  const offers = await prisma.matchProposal.findMany({
    where: { clubId: { in: [...clubMap.keys()] }, status: "open", acceptorPlayerId: null, type, proposerPlayer: { is: { active: true, mergedIntoPlayerId: null } },
      courtReservation: { is: { status: "active", startsAt: { gt: now } } } },
    select: { id: true, clubId: true, type: true, proposerPlayer: { select: { id: true, skillLevelConfirmed: true, skillLevel: true } },
      courtReservation: { select: { startsAt: true, endsAt: true, courtNumber: true } } },
    orderBy: [{ courtReservation: { startsAt: "asc" } }, { id: "asc" }]
  });
  const matches = offers.filter(m => {
    const club = clubMap.get(m.clubId)!;
    const day = courtDateKey(m.courtReservation.startsAt);
    return (!date || day === date) && !club.closedDays.some(d => d.closedOn.toISOString().slice(0, 10) === day) &&
      bookingCourts(club).some(c => c.number === m.courtReservation.courtNumber);
  });
  const firstInClub = new Map<string, string>();
  for (const match of matches) if (!firstInClub.has(match.clubId)) firstInClub.set(match.clubId, match.id);
  const pins = [...firstInClub.keys()].map(id => {
    const { name, city, latitude, longitude } = clubMap.get(id)!;
    return { id, name, city, latitude, longitude };
  }).filter(c => c.latitude !== null && c.longitude !== null);
  const params = new URLSearchParams();
  if (query.city) params.set("city", query.city);
  if (type) params.set("type", type);
  if (date) params.set("date", date);
  params.set("map", query.map === "1" ? "0" : "1");
  const login = "/login?next=%2Fopen-matches";
  const createPath = "/open-matches?create=1#pick-club";
  const createHref = !user ? `/login?next=${encodeURIComponent(createPath)}` : !player?.active ? "/players/me" : createPath;
  return <main className="app-shell open-matches"><Navigation />
    <header className="match-discovery-header"><div><h1>{t.openMatches}</h1><p>{t.findOpponent}</p></div>
      <Link className="primary-link" href={createHref}><Plus aria-hidden="true" size={18}/>{t.proposeMatch}</Link>
    </header>
    {query.create === "1" && player?.active ? <ClubPicker clubs={clubs.map(c => ({ id: c.id, label: [c.name, c.city].filter(Boolean).join(" · ") }))}
      selectLabel={t.selectClub} submitLabel={t.chooseSlot} /> : null}
    {query.notice === "unavailable" ? <p className="warning-box" role="alert">{t.openMatchUnavailable}</p> : null}
    <form className="match-filters" action="/open-matches">
      <label>{t.city}<select name="city" defaultValue={query.city ?? ""}><option value="">{t.allCities}</option>{cities.map(city => <option key={city}>{city}</option>)}</select></label>
      <label>{t.matchType}<select name="type" defaultValue={type ?? ""}><option value="">{t.allMatchTypes}</option><option value="friendly">{t.friendlyMatch}</option><option value="competitive">{t.competitiveMatch}</option></select></label>
      <label>{t.date}<input name="date" type="date" min={courtDateKey(now)} defaultValue={date} /></label>
      {query.map === "1" ? <input type="hidden" name="map" value="1"/> : null}
      <button type="submit"><Search aria-hidden="true" size={16}/>{t.filter}</button><Link href="/open-matches">{t.clearFilters}</Link>
    </form>
    <div className="match-result-summary"><strong>{matches.length} · {t.openMatches}</strong><span>{firstInClub.size} · {t.clubs}</span>
      {features.club_maps && pins.length > 0 ? <Link href={`/open-matches?${params}`}><MapIcon aria-hidden="true" size={16}/>{query.map === "1" ? t.hideMap : t.showMap}</Link> : null}
    </div>
    {features.club_maps && query.map === "1" && pins.length > 0 ? <ClubDirectoryMap clubs={pins} matchAnchors /> : null}
    {!matches.length ? <section className="match-empty"><Handshake aria-hidden="true" size={30}/><h2>{t.noMatchProposals}</h2><Link href={createHref}>{t.proposeMatch}</Link></section> :
      <div className="open-match-grid">{matches.map(m => {
        const club = clubMap.get(m.clubId)!;
        const r = m.courtReservation;
        const photo = courtPhotos(club.courtPhotos)[0];
        const own = player?.id === m.proposerPlayer.id;
        return <article className="open-match-card" id={firstInClub.get(club.id) === m.id ? `match-club-${club.id}` : undefined} key={m.id}>
          <div className="match-card-heading">{photo ? <img src={photo.url} width="84" height="70" alt="" loading="lazy"/> : null}
            <div><small>{m.type === "friendly" ? t.friendlyMatch : t.competitiveMatch}</small><h2><Link href={`/clubs/${club.id}?bookingDate=${courtDateKey(r.startsAt)}#reservas`}>{club.name}</Link></h2></div></div>
          <p><MapPin size={16}/>{club.city} · {t.court} {courtLabel(r.courtNumber, club.censusCourts)}</p>
          <p><CalendarClock size={16}/><time dateTime={r.startsAt.toISOString()}>{formatCourtBookingDay(r.startsAt, locale)} · {formatCourtBookingTime(r.startsAt)} - {formatCourtBookingTime(r.endsAt)}</time></p>
          <p><UserRoundPlus size={16}/>{t.oneOpenPlace}{m.type === "competitive" && m.proposerPlayer.skillLevelConfirmed ? ` · ${t.skillLevel} ${Number(m.proposerPlayer.skillLevel).toLocaleString(locale, { maximumFractionDigits: 2 })}` : ""}</p>
          <div className="match-card-action">{!user ? <Link href={login}>{t.signInToJoin}</Link> : own ? <span>{t.yourProposal}</span>
            : canJoinOpenMatch(player, m) ? <form action={joinOpenMatch}><input type="hidden" name="proposalId" value={m.id}/><input type="hidden" name="clubId" value={club.id}/><button type="submit">{t.acceptMatchProposal}</button></form>
            : <span>{!player?.active ? t.activePlayerNeeded : t.levelNotEligible}</span>}</div>
        </article>;
      })}</div>}
  </main>;
}
