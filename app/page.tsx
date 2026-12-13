import Link from "next/link";
import { ArrowUpRight, Building2, ListOrdered, Trophy, UsersRound } from "lucide-react";
import { HomeTournamentCarousel, type HomeTournamentSlide } from "@/app/home-tournament-carousel";
import { Navigation } from "@/app/navigation";
import { ClubCrest } from "@/src/components/club-crest";
import { CourtSearch } from "@/src/components/court-search";
import { courtPhotos } from "@/src/lib/court-catalogue";
import { getCurrentUser } from "@/src/lib/auth";
import { activeClubWhere, activePlayerWhere, catalunyaCatalogueWhere } from "@/src/lib/entity-activity";
import { getFeatureSettings } from "@/src/lib/features";
import { getDictionary } from "@/src/lib/i18n";
import { prisma } from "@/src/lib/prisma";

export const dynamic = "force-dynamic";

type HomeTournament = Awaited<ReturnType<typeof getHomeTournaments>>[number];

function dateRangeLabel(start: Date | null, end: Date | null, locale: string, noDate: string) {
  const startLabel = start?.toLocaleDateString(locale, { day: "numeric", month: "short" }) ?? noDate;
  const endLabel = end?.toLocaleDateString(locale, { day: "numeric", month: "short" }) ?? startLabel;
  return startLabel === endLabel ? startLabel : `${startLabel} - ${endLabel}`;
}

function tournamentSlides({
  tournaments,
  locale,
  labels
}: {
  tournaments: HomeTournament[];
  locale: string;
  labels: Record<string, string>;
}): HomeTournamentSlide[] {
  return tournaments.map((tournament) => ({
    id: `upcoming-${tournament.id}`,
    href: `/tournaments/${tournament.id}`,
    title: tournament.name,
    posterUrl: tournament.posterUrl,
    statusLabel: labels.upcomingTournament,
    dateLabel: dateRangeLabel(tournament.startsAt, tournament.endsAt, locale, labels.noDate),
    locationLabel: tournament.hostClub?.name ?? labels.noVenue,
    detailLabel: `${labels.registration}: ${tournament.registrationDeadline?.toLocaleDateString(locale) ?? labels.noDeadline}`
  }));
}

function getHomeTournaments(now: Date) {
  const tournamentInclude = {
    hostClub: { select: { id: true, name: true, logoUrl: true } },
    matches: {
      select: {
        id: true,
        competitionCategoryId: true,
        matchType: true,
        status: true,
        roundNumber: true,
        winnerPlayerId: true,
        homePlayerId: true,
        awayPlayerId: true,
        homePlayerNameAtMatchTime: true,
        awayPlayerNameAtMatchTime: true
      }
    }
  };

  return prisma.competition.findMany({
    where: { type: "tournament", startsAt: { gte: now } },
    include: tournamentInclude,
    orderBy: [{ startsAt: "asc" }, { name: "asc" }],
    take: 5
  });
}

export default async function Home() {
  const now = new Date();
  const [user, { locale, t }, clubs, features, playerCount, clubCount, leagueCount, tournamentCount] = await Promise.all([
    getCurrentUser(),
    getDictionary(),
    prisma.club.findMany({
      where: { AND: [activeClubWhere, { censusAvailableCourts: { gt: 0 } }] },
      orderBy: [{ province: "asc" }, { name: "asc" }],
      select: { id: true, name: true, logoUrl: true, city: true, courtPhotos: true, censusAvailableCourts: true },
      take: 8
    }),
    getFeatureSettings(),
    prisma.player.count({ where: activePlayerWhere }),
    prisma.club.count({ where: catalunyaCatalogueWhere }),
    prisma.competition.count({ where: { type: { in: ["individual_league", "team_league"] } } }),
    prisma.competition.count({ where: { type: "tournament" } })
  ]);
  const homeTournaments = features.tournaments ? await getHomeTournaments(now) : [];
  const modules = [
    { title: t.players, count: playerCount, icon: UsersRound, href: "/admin/players" },
    { title: t.clubs, count: clubCount, icon: Building2, href: "/admin/clubs" },
    ...(features.leagues ? [{ title: t.leagues, count: leagueCount, icon: ListOrdered, href: "/admin/leagues" }] : []),
    ...(features.tournaments ? [{ title: t.tournaments, count: tournamentCount, icon: Trophy, href: "/manager/tournaments" }] : [])
  ];
  const slides = tournamentSlides({ tournaments: homeTournaments, locale, labels: t });

  return (
    <main className="app-shell squash-home">
      <Navigation />
      <section className="court-home-hero">
        <img className="court-hero-image" src="/courts/hero.webp" alt={t.squashCourts} width="1600" height="1200" fetchPriority="high" />
        <div className="court-hero-content">
          <p className="court-hero-brand">SQUASHFLOW<span>.</span></p>
          <h1><span>{t.squashCourts}</span><br /><span>{t.playInCatalunya}<i>.</i></span></h1>
          <CourtSearch t={t} />
          <div className="court-popular-cities">{["Barcelona", "Badalona", "Terrassa", "Girona"].map((city) => <Link href={`/admin/clubs?q=${encodeURIComponent(city)}`} key={city}>{city}</Link>)}</div>
        </div>
      </section>

      <section className="home-court-section">
        <div className="home-section-heading"><h2>{t.courtsInCatalunya}</h2><Link href="/admin/clubs">{t.viewAllCourts}</Link></div>
        <div className="home-courts">{clubs.filter((club) => courtPhotos(club.courtPhotos).length).slice(0, 4).map((club) => {
          const photo = courtPhotos(club.courtPhotos)[0];
          return <Link href={`/clubs/${club.id}`} className="home-court" key={club.id}><img src={photo.url} alt={photo.alt} width="600" height="400" loading="lazy" /><h3>{club.name}</h3><span>{club.city} · {club.censusAvailableCourts} {t.usableCourts}</span></Link>;
        })}</div>
      </section>

      <section className="module-grid" aria-label={t.publicAccess}>
        {modules.map((module) => {
          const Icon = module.icon;
          return (
            <Link className="module" href={module.href} key={module.href}>
              <div className="module-top"><Icon aria-hidden="true" size={22} /><ArrowUpRight aria-hidden="true" size={18} /></div>
              <strong>{module.count.toLocaleString(locale)}</strong>
              <span>{module.title}</span>
            </Link>
          );
        })}
      </section>

      {clubs.some((club) => club.logoUrl) ? (
        <section className="home-club-strip" aria-label={t.clubLogos}>
          {clubs.filter((club) => club.logoUrl).map((club) => (
            <Link href={`/clubs/${club.id}`} key={club.id} title={club.name}>
              <ClubCrest logoUrl={club.logoUrl} clubName={club.name} size="tiny" />
            </Link>
          ))}
        </section>
      ) : null}

      <HomeTournamentCarousel slides={slides} title={t.featuredTournaments} posterLabel={t.poster} />

    </main>
  );
}
