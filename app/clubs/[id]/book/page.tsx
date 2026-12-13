import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, Clock3, MapPin, Check, LockKeyhole } from "lucide-react";
import { Navigation } from "@/app/navigation";
import { getCurrentUser } from "@/src/lib/auth";
import { bookingCourts, censusCourtFields, courtPhotos } from "@/src/lib/court-catalogue";
import { getBookingPlayer } from "@/src/lib/booking-player";
import { courtDateKey, courtLocalDateTimeToUtc, courtWeekStart, addDaysToCourtDateKey, formatCourtBookingDay, formatCourtBookingTime } from "@/src/lib/court-booking-time";
import { catalunyaCatalogueWhere } from "@/src/lib/entity-activity";
import { requireFeature } from "@/src/lib/features";
import { getDictionary } from "@/src/lib/i18n";
import { prisma } from "@/src/lib/prisma";
import { confirmCourtBookingAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function ConfirmBooking({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ date?: string; hour?: string; court?: string }>;
}) {
  await requireFeature("court_bookings");
  const { id } = await params;
  const query = await searchParams;
  if (!/^[a-f0-9-]{36}$/i.test(id) || !/^\d{4}-\d{2}-\d{2}$/.test(query.date ?? "")) notFound();
  const hour = Number(query.hour);
  const court = Number(query.court);
  if (!Number.isInteger(hour) || hour < 8 || hour > 20 || !Number.isInteger(court) || court < 1) notFound();
  const startsAt = courtLocalDateTimeToUtc(query.date!, hour);
  if (Number.isNaN(startsAt.getTime()) || courtDateKey(startsAt) !== query.date) notFound();
  const endsAt = new Date(startsAt.getTime() + 3600000);
  const now = new Date();
  const endWindow = courtLocalDateTimeToUtc(addDaysToCourtDateKey(courtDateKey(courtWeekStart(now)), 14));
  const [club, user, { locale, t }] = await Promise.all([
    prisma.club.findFirst({ where: { ...catalunyaCatalogueWhere, id, managesCourtBookings: true }, include: { censusCourts: { select: censusCourtFields }, closedDays: { where: { closedOn: new Date(`${query.date}T00:00:00Z`) } } } }),
    getCurrentUser(), getDictionary()
  ]);
  const resource = club && bookingCourts(club).find((item) => item.number === court);
  if (!club || !resource) notFound();
  const overlap = await prisma.courtReservation.count({ where: { clubId: id, courtNumber: court, status: "active", startsAt: { lt: endsAt }, endsAt: { gt: startsAt } } });
  const available = startsAt > now && startsAt < endWindow && courtDateKey(startsAt) === query.date && !club.closedDays.length && !overlap;
  const player = user ? await getBookingPlayer(user.id) : null;
  const allowed = player?.active && (club.publicCourtAccess || player.memberships.some((membership) => membership.clubId === id));
  const returnTo = `/clubs/${id}/book?date=${query.date}&hour=${hour}&court=${court}`;
  const photo = courtPhotos(club.courtPhotos)[0];

  return <main className="app-shell"><Navigation /><section className="booking-confirmation">
    <Link className="back-link" href={`/clubs/${id}?bookingDate=${query.date}#reservas`}>{t.viewClub}</Link>
    <h1>{t.bookingSummary}</h1>
    <div className="booking-confirmation-layout">
      {photo ? <img className="booking-confirmation-photo" src={photo.url} alt={photo.alt} width="900" height="700" /> : null}
      <div className="booking-confirmation-data">
        <h2>{club.name}</h2><p><MapPin size={18} />{club.city}</p>
        <p><CalendarDays size={18} />{formatCourtBookingDay(startsAt, locale)}</p>
        <p><Clock3 size={18} />{formatCourtBookingTime(startsAt)} - {formatCourtBookingTime(endsAt)} · 60 min</p>
        <p><strong>{t.court} {resource.label}</strong></p>
        <p className="booking-payment-note">{t.bookingNoPayment}</p>
        {!available ? <p className="warning-box" role="alert">{t.bookingSlotUnavailable}</p>
          : !user ? <Link className="primary-link" href={`/login?next=${encodeURIComponent(returnTo)}`}><LockKeyhole size={18} />{t.signIn}</Link>
          : !allowed ? <p className="warning-box">{!player ? t.createMyProfile : t.membersOnlyBookingWarning}</p>
          : <form action={confirmCourtBookingAction}><input type="hidden" name="clubId" value={id} /><input type="hidden" name="courtNumber" value={court} /><input type="hidden" name="startsAt" value={startsAt.toISOString()} /><button type="submit"><Check size={18} />{t.confirmBooking}</button></form>}
      </div>
    </div>
  </section></main>;
}
