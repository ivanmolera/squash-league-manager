export function formatPlayerListName(player: { firstName: string; lastName: string }) {
  return `${player.lastName}, ${player.firstName}`;
}

function formatDisplayNameAsListName(displayName: string) {
  const value = displayName.trim();
  if (!value || value.includes(",")) return value;
  const parts = value.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return value;
  return `${parts.slice(1).join(" ")}, ${parts[0]}`;
}

export function publicAccountName(user: { id: string; displayName: string | null }) {
  const name = user.displayName?.trim();
  return name && !name.includes("@") && !/^\+?[\d\s().-]{7,}$/.test(name) ? name : `#${user.id.slice(0, 8)}`;
}

export function formatUserManagerName(user: {
  id: string;
  displayName: string | null;
  player?: { firstName: string; lastName: string } | null;
}) {
  return user.player
    ? formatPlayerListName(user.player)
    : formatDisplayNameAsListName(publicAccountName(user));
}

export function formatClubManagerName(
  player: { firstName: string; lastName: string } | null,
  account: { displayName: string | null } | null
) {
  if (player) return `${player.firstName} ${player.lastName}`.trim();
  if (!account) return null;
  const displayName = account.displayName?.trim();
  if (!displayName || displayName.includes("@") || /^\+?[\d\s().-]{7,}$/.test(displayName)) return null;
  const separator = displayName.indexOf(",");
  return separator < 0
    ? displayName
    : `${displayName.slice(separator + 1).trim()} ${displayName.slice(0, separator).trim()}`.trim();
}
