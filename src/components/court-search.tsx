import { CalendarDays, MapPin, Search } from "lucide-react";
import { addDaysToCourtDateKey, courtDateKey, courtWeekStart } from "@/src/lib/court-booking-time";
import type { Dictionary } from "@/src/lib/i18n";

export function CourtSearch({ t, query = "", date = courtDateKey(new Date()), compact = false }: {
  t: Dictionary; query?: string; date?: string; compact?: boolean;
}) {
  const today = courtDateKey(new Date());
  const end = addDaysToCourtDateKey(courtDateKey(courtWeekStart()), 13);
  return (
    <form action="/admin/clubs" className={`court-search${compact ? " is-compact" : ""}`}>
      <label><MapPin size={20} aria-hidden="true" /><span>{t.whereToPlay}<input type="search" name="q" defaultValue={query} placeholder={t.cityOrClub} /></span></label>
      <label><CalendarDays size={20} aria-hidden="true" /><span>{t.date}<input aria-label={t.date} name="date" type="date" min={today} max={end} defaultValue={date} /></span></label>
      <button type="submit"><Search size={20} aria-hidden="true" /><span>{t.findCourts}</span></button>
    </form>
  );
}
