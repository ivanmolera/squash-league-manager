export function ownsPlayerContact(viewerId: string | null | undefined, ownerId: string | null | undefined) {
  return Boolean(viewerId && ownerId && viewerId === ownerId);
}

// An omitted update preserves the existing private values on an administrative sports edit.
export function privateContactUpdate(viewerId: string, ownerId: string | null, email: string | null, phone: string | null) {
  return ownsPlayerContact(viewerId, ownerId) ? { contactEmail: email, contactPhone: phone } : {};
}

export const playerProfileFields = {
  id: true, userId: true, mergedIntoPlayerId: true, firstName: true, lastName: true,
  isSportsProfile: true, gender: true, profilePhotoUrl: true, genericProfileVariant: true,
  birthDate: true, dominantHand: true, heightCm: true, weightKg: true, racketBrand: true,
  showPhysicalPublic: true, skillLevelConfirmed: true, skillLevel: true, receivesMatchCommunications: true
} as const;
