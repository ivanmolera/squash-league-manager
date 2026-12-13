export function visibleMatchClubs(player: { active: boolean; memberships: { clubId: string }[] } | null) {
  const memberIds = player?.active ? player.memberships.map(m => m.clubId) : [];
  return { OR: [{ publicCourtAccess: true }, { id: { in: memberIds } }] };
}

export function canJoinOpenMatch(
  player: { id: string; active: boolean; skillLevelConfirmed: boolean; skillLevel: unknown } | null,
  match: { type: string; proposerPlayer: { id: string; skillLevelConfirmed: boolean; skillLevel: unknown } }
) {
  if (!player?.active || player.id === match.proposerPlayer.id) return false;
  return match.type === "friendly" || (player.skillLevelConfirmed && match.proposerPlayer.skillLevelConfirmed &&
    Math.abs(Number(player.skillLevel) - Number(match.proposerPlayer.skillLevel)) <= 2);
}
