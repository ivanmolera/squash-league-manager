import Link from "next/link";
import { Clock3, ImageOff, MapPin, Map, SlidersHorizontal, Pencil, Plus } from "lucide-react";
import { ClubDirectoryMap } from "@/app/admin/clubs/club-directory-map";
import { Navigation } from "@/app/navigation";
import { ClubCrest } from "@/src/components/club-crest";
import { CourtSearch } from "@/src/components/court-search";
import { SaveConfirmation } from "@/app/leagues/[id]/edit/save-confirmation";
import { getCurrentUser, isManagerFor } from "@/src/lib/auth";
import { catalunyaCatalogueWhere } from "@/src/lib/entity-activity";
import { availableCourtCount, bookingCourts, censusCourtFields, courtPhotos, matchesCourtSearch } from "@/src/lib/court-catalogue";
import { addDaysToCourtDateKey, COURT_SLOT_MINUTES, courtBookingUrl, courtDateKey, courtLocalDateTimeToUtc, courtSlots, courtWeekStart, freeCourtNumbers } from "@/src/lib/court-booking-time";
import { getFeatureSettings } from "@/src/lib/features";
import { getDictionary } from "@/src/lib/i18n";
import { formatClubManagerName } from "@/src/lib/names";
import { prisma } from "@/src/lib/prisma";

export const dynamic = "force-dynamic";

export default async function ClubsPage({ searchParams }: {
  searchParams?: Promise<{ q?: string; city?: string; date?: string; hour?: string; booking?: string; map?: string; clubError?: string; saved?: string }>;
}) {
  const query = await searchParams ?? {};
  const now = new Date();
  const today = courtDateKey(now);
  const lastDay = addDaysToCourtDateKey(courtDateKey(courtWeekStart(now)), 13);
  const date = query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date) && query.date >= today && query.date <= lastDay
    && courtDateKey(courtLocalDateTimeToUtc(query.date)) === query.date ? query.date : today;
  const dayStart = courtLocalDateTimeToUtc(date);
  const dayEnd = courtLocalDateTimeToUtc(addDaysToCourtDateKey(date, 1));
  const selectedTime = courtSlots.find((slot) => slot.time === query.hour || (slot.minute === 0 && String(slot.hour) === query.hour))?.time ?? "";
  const daySlots = courtSlots.filter((slot) => !selectedTime || slot.time === selectedTime)
    .map((slot) => ({ ...slot, startsAt: courtLocalDateTimeToUtc(date, slot.hour, slot.minute) }))
    .filter((slot) => slot.startsAt >= now);
  const [clubs, currentUser, { t, locale }, features] = await Promise.all([
    prisma.club.findMany({
      where: catalunyaCatalogueWhere,
      include: {
        censusCourts: { select: censusCourtFields },
        manager: { select: { displayName: true } }, managerPlayer: { select: { firstName: true, lastName: true } },
        closedDays: { where: { closedOn: new Date(`${date}T00:00:00Z`) }, select: { id: true } },
        courtReservations: { where: { status: "active", startsAt: { lt: dayEnd }, endsAt: { gt: dayStart } }, select: { courtNumber: true, startsAt: true, endsAt: true } }
      },
      orderBy: [{ managesCourtBookings: "desc" }, { name: "asc" }]
    }),
    getCurrentUser(), getDictionary(), getFeatureSettings()
  ]);
  const isAdmin = currentUser?.roles.some((role) => role.role === "admin");
  const items = clubs.filter((club) => (!query.city || club.city?.localeCompare(query.city, locale, { sensitivity: "base" }) === 0)
    && matchesCourtSearch(club, query.q ?? "")).map((club) => {
    const numbers = bookingCourts(club).map((court) => court.number);
    const online = features.court_bookings && club.managesCourtBookings && numbers.length > 0;
    const slots = online && !club.closedDays.length ? daySlots.flatMap((slot) => {
      const [courtNumber] = freeCourtNumbers(numbers, club.courtReservations, slot.startsAt);
      return courtNumber ? [{ ...slot, courtNumber }] : [];
    }) : [];
    return { club, online, slots };
  }).filter((item) => query.booking !== "online" || (item.online && item.slots.length > 0));
  const mapClubs = items.map(({ club }) => ({ id: club.id, name: club.name, city: club.city, latitude: club.latitude, longitude: club.longitude }));
  const showMap = features.club_maps && query.map !== "0" && mapClubs.some((club) => club.latitude !== null && club.longitude !== null);
  const url = (updates: Record<string, string>) => {
    const params = new URLSearchParams({ q: query.q ?? "", ...(query.city ? { city: query.city } : {}), date, hour: query.hour ?? "", booking: query.booking ?? "", map: query.map ?? "1", ...updates });
    return `/admin/clubs?${params}`;
  };

  return (
    <main className="app-shell court-catalogue">
      <Navigation />
      <header className="catalogue-heading">
        <div><p className="eyebrow">CATALUNYA</p><h1>{t.squashCourts}</h1></div>
        {isAdmin ? <div className="heading-actions"><Link className="secondary-link" href="/admin/clubs/new"><Plus size={18} />{t.createNewClub}</Link><Link className="secondary-link" href="/admin/visibility?kind=clubs">{t.entityActivity}</Link></div> : null}
      </header>
      {query.saved ? <SaveConfirmation message={t.savedChanges} /> : null}
      {query.clubError ? <p className="warning-box">{t.clubFormError}</p> : null}
      <CourtSearch t={t} query={query.q || query.city} date={date} compact />
      <form className="catalogue-filters" action="/admin/clubs">
        <input type="hidden" name="q" value={query.q ?? ""} /><input type="hidden" name="date" value={date} /><input type="hidden" name="map" value={query.map ?? "1"} />
        {query.city ? <input type="hidden" name="city" value={query.city} /> : null}
        <label><Clock3 size={17} aria-hidden="true" /><select aria-label={t.time} name="hour" defaultValue={selectedTime}><option value="">{t.time}</option>{courtSlots.map(({ time }) => <option value={time} key={time}>{time}</option>)}</select></label>
        {features.court_bookings ? <label><select aria-label={t.onlineBooking} name="booking" defaultValue={query.booking ?? ""}><option value="">{t.allClubs}</option><option value="online">{t.onlineBooking}</option></select></label> : null}
        <button type="submit" className="secondary-button"><SlidersHorizontal size={17} />{t.filter}</button>
        <Link className="catalogue-reset" href="/admin/clubs">{t.clearFilters}</Link>
        {features.club_maps ? <Link className="secondary-link catalogue-map-toggle" href={url({ map: showMap ? "0" : "1" })}><Map size={17} />{showMap ? t.hideMap : t.showMap}</Link> : null}
        {features.club_maps && query.map === undefined ? <Link className="secondary-link catalogue-mobile-map-toggle" href={url({ map: "1" })}><Map size={17} />{t.showMap}</Link> : null}
      </form>
      <div className="catalogue-results-count"><strong>{items.length}</strong> {t.clubs} <span>·</span> {new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", weekday: "long", timeZone: "Europe/Madrid" }).format(dayStart)}</div>
      <section className={`catalogue-layout${showMap ? " has-map" : ""}${query.map === undefined ? " map-default" : ""}`}>
        <div className="court-card-grid">
          {!items.length ? <p className="muted">{t.noMatchingClubs}</p> : null}
          {items.map(({ club, online, slots }) => {
            const photo = courtPhotos(club.courtPhotos)[0];
            const manager = formatClubManagerName(club.managerPlayer, club.manager);
            return (
              <article className="court-card" key={club.id}>
                <Link className="court-card-photo" href={`/clubs/${club.id}?bookingDate=${date}`}>
                  {photo ? <img src={photo.url} alt={photo.alt} width="600" height="400" loading="lazy" /> : <div className="court-no-photo"><ImageOff size={28} /><span>{t.courtPhotoUnavailable}</span></div>}
                  <span className="court-count">{availableCourtCount(club.censusAvailableCourts ?? club.availableCourts, t)}</span>
                </Link>
                <div className="court-card-body">
                  <div className="court-card-title">
                    <h2><Link href={`/clubs/${club.id}?bookingDate=${date}`}>{club.name}</Link></h2>
                    {isAdmin || isManagerFor(currentUser, club.managerUserId) ? <Link className="court-edit" title={t.edit} href={`/clubs/${club.id}/edit`}><Pencil size={16} /><span className="sr-only">{t.edit}</span></Link> : null}
                  </div>
                  <div className="court-card-info">
                    <div><p className="court-card-location"><MapPin size={15} />{club.city}</p>
                      {manager ? <p className="court-card-manager">{t.assignedManager}:<br />{manager}</p> : null}
                    </div>
                    {club.logoUrl ? <ClubCrest clubName={club.name} logoUrl={club.logoUrl} decorative /> : null}
                  </div>
                  <div className="court-card-booking">
                    {online ? <>
                      <p className="court-card-status"><Clock3 size={15} />{club.publicCourtAccess ? t.onlineBooking : t.membersOnlyCourtAccess}</p>
                      <div className="court-quick-slots">
                        {slots.slice(0, 4).map((slot) => <Link key={slot.time} href={courtBookingUrl(club.id, date, slot, slot.courtNumber)}><strong>{slot.time}</strong><span>{COURT_SLOT_MINUTES} min</span></Link>)}
                        {!slots.length ? <span className="muted">{t.noAvailableSlots}</span> : null}
                      </div>
                    </> : <p className="court-card-status">{t.contactClub}</p>}
                  </div>
                  <Link className="court-card-link" href={`/clubs/${club.id}?bookingDate=${date}${online ? "#reservas" : ""}`}>{online ? t.viewAllCourts : t.viewClub}</Link>
                </div>
              </article>
            );
          })}
        </div>
        {showMap ? <ClubDirectoryMap clubs={mapClubs} /> : null}
      </section>
    </main>
  );
}
