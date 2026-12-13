export function isGoogleAuthoritativeEmail(email: string, hostedDomain?: string | null) {
  const domain = email.toLowerCase().split("@")[1];
  return domain === "gmail.com" || domain === "googlemail.com" || Boolean(hostedDomain && domain === hostedDomain.toLowerCase());
}

export function splitGoogleName(givenName?: string, familyName?: string, fullName?: string) {
  const name = (value?: string) => value && !value.includes("@") && !/^\+?[\d\s().-]{7,}$/.test(value.trim()) ? value.trim() : "";
  const first = name(givenName);
  const last = name(familyName);
  if (first && last) return { firstName: first, lastName: last };
  const [head, ...tail] = name(fullName).split(/\s+/);
  return first || head ? { firstName: first || head, lastName: last || tail.join(" ") } : null;
}
