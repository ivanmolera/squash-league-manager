type ClubCrestSize = "tiny" | "small" | "large";

export function ClubCrest({
  logoUrl,
  clubName,
  size = "small",
  decorative = false
}: {
  logoUrl?: string | null;
  clubName: string;
  size?: ClubCrestSize;
  decorative?: boolean;
}) {
  const className = `club-crest club-crest-${size}`;

  if (logoUrl) {
    return <img className={className} src={logoUrl} alt={decorative ? "" : `Escudo de ${clubName}`} />;
  }

  return (
    <span className={`${className} club-crest-fallback`} aria-hidden={decorative || undefined} aria-label={decorative ? undefined : `Escudo genérico de ${clubName}`} role="img">
      <span className="club-crest-shield" />
    </span>
  );
}
