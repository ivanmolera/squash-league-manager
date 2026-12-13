import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { changePlayerPasswordAction, reopenPlayerSkillQuestionnaireAction, requestJoinClubAction, savePlayerAction, savePlayerSkillQuestionnaireAction } from "@/app/admin/actions";
import { Navigation } from "@/app/navigation";
import { getCurrentUser } from "@/src/lib/auth";
import { ownsPlayerContact, playerProfileFields } from "@/src/lib/contact-privacy";
import { getOwnPlayerContact } from "@/src/lib/own-player-contact";
import { activeClubWhere } from "@/src/lib/entity-activity";
import { getFeatureSettings } from "@/src/lib/features";
import { getDictionary } from "@/src/lib/i18n";
import { prisma } from "@/src/lib/prisma";
import { SaveConfirmation } from "./save-confirmation";
import { enableSportsProfileAction, updateResponsibleAction } from "@/app/admin/players/new/actions";

export const dynamic = "force-dynamic";

export default async function EditPlayerPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ saved?: string; joinRequested?: string; joinEmailFailed?: string; joinAlready?: string; error?: string; converted?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const [player, currentUser, dictionary, features, currentSeason, clubs] = await Promise.all([
    prisma.player.findUnique({
      where: { id },
      select: {
        ...playerProfileFields,
        user: { select: { preferredLocale: true, emailVerified: true, receivesCompetitionAlerts: true, credential: { select: { userId: true } } } },
        memberships: {
          include: { club: true, season: true },
          orderBy: [{ season: { startsAt: "desc" } }, { fromDate: "desc" }]
        },
        joinRequests: {
          where: { status: "pending" },
          include: { club: true, season: true },
          orderBy: { requestedAt: "desc" }
        }
      }
    }),
    getCurrentUser(),
    getDictionary(),
    getFeatureSettings(),
    prisma.season.findFirst({
      where: {
        status: "active",
        name: { contains: "/" },
        startsAt: { lte: new Date() },
        endsAt: { gte: new Date() }
      },
      orderBy: { startsAt: "desc" }
    }),
    prisma.club.findMany({ where: activeClubWhere, select: { id: true, name: true, managerUserId: true, managerPlayerId: true }, orderBy: [{ province: "asc" }, { name: "asc" }] })
  ]);
  const { t } = dictionary;
  if (!player) notFound();
  if (player.mergedIntoPlayerId) redirect(`/players/${player.mergedIntoPlayerId}/edit`);
  const isAdmin = Boolean(currentUser?.roles.some((role) => role.role === "admin"));
  const isOwnProfile = ownsPlayerContact(currentUser?.id, player.userId);
  if (!isAdmin && !isOwnProfile) notFound();
  const contact = isOwnProfile ? await getOwnPlayerContact(id) : null;
  if (!player.isSportsProfile) {
    return (
      <main className="app-shell">
        <Navigation />
        <section className="edit-stack">
          <form className="admin-form" action={updateResponsibleAction}>
            <h1>{t.responsibleOnlyType}</h1>
            {query?.error === "duplicate_email" ? <p className="form-error" role="alert">{t.registrationEmailExists}</p> : null}
            <input type="hidden" name="playerId" value={player.id} />
            <label>{t.firstName}<input name="firstName" defaultValue={player.firstName} required /></label>
            <label>{t.lastName}<input name="lastName" defaultValue={player.lastName} required /></label>
            {contact ? <>
              <label>{t.email}<input name="email" type="email" defaultValue={contact.email ?? ""} readOnly /></label>
              <label>{t.phone}<input name="phone" type="tel" defaultValue={contact.phone ?? ""} /></label>
            </> : null}
            <button type="submit">{t.save}</button>
          </form>
          {isAdmin ? (
            <form className="admin-form" action={enableSportsProfileAction}>
              <input type="hidden" name="playerId" value={player.id} />
              <button type="submit">{t.enableSportsProfile}</button>
            </form>
          ) : null}
          {player.userId && (isAdmin || player.user?.credential) ? (
            <form className="admin-form" action={changePlayerPasswordAction}>
              <h2>{t.changePassword}</h2>
              <input type="hidden" name="playerId" value={player.id} />
              {!isAdmin ? <label>{t.currentPassword}<input name="currentPassword" type="password" autoComplete="current-password" required /></label> : null}
              <label>{t.newPassword}<input name="newPassword" type="password" autoComplete="new-password" minLength={8} required /></label>
              <label>{t.repeatNewPassword}<input name="confirmPassword" type="password" autoComplete="new-password" minLength={8} required /></label>
              <button type="submit">{isAdmin ? t.updatePassword : t.changePassword}</button>
            </form>
          ) : null}
          {isOwnProfile && !player.user?.credential ? <Link className="back-link" href="/forgot-password">{t.setPasswordByEmail}</Link> : null}
        </section>
      </main>
    );
  }
  const currentMembership = currentSeason
    ? player.memberships.find((membership) => membership.seasonId === currentSeason.id && !membership.toDate)
    : null;
  const pendingJoinRequest = currentSeason
    ? player.joinRequests.find((request) => request.seasonId === currentSeason.id)
    : player.joinRequests[0] ?? null;
  const requestableClubs = clubs.filter((club) => club.id !== currentMembership?.clubId);

  return (
    <main className="app-shell">
      <Navigation />
      <section className="edit-stack">
        <form className="admin-form" action={savePlayerAction}>
          <h1>{t.myProfile}</h1>
          {query?.saved === "1" ? <SaveConfirmation message={t.savedChanges} /> : null}
          {query?.converted === "1" ? <SaveConfirmation message={t.sportsProfileEnabled} /> : null}
          {query?.error === "duplicate_email" ? <p className="form-error" role="alert">{t.registrationEmailExists}</p> : null}
          {query?.joinRequested === "1" ? <SaveConfirmation message={t.clubJoinRequestSent} /> : null}
          {query?.joinEmailFailed === "1" ? <p className="warning-box">{t.clubJoinRequestEmailFailed}</p> : null}
          {query?.joinAlready === "1" ? <p className="warning-box">{t.alreadyBelongsToClub}</p> : null}
          <input type="hidden" name="playerId" value={player.id} />
          <input type="hidden" name="profilePhotoUrl" value={player.profilePhotoUrl ?? ""} />
          <label>{t.firstName}<input name="firstName" defaultValue={player.firstName} required /></label>
          <label>{t.lastName}<input name="lastName" defaultValue={player.lastName} required /></label>
          <label>{t.photo}<input name="profilePhoto" type="file" accept="image/*" /></label>
          {contact ? <>
            <label>{t.email}<input name="email" type="email" defaultValue={contact.email ?? ""} readOnly /></label>
            <label>{t.phone}<input name="phone" type="tel" defaultValue={contact.phone ?? ""} /></label>
          </> : null}
          <label>{t.preferredLocale}
            <select name="preferredLocale" defaultValue={player.user?.preferredLocale ?? "es"}>
              <option value="ca">{t.catalan}</option><option value="es">{t.spanish}</option><option value="en">{t.english}</option>
            </select>
          </label>
          <label>{t.gender}
            <select name="gender" defaultValue={player.gender}>
              <option value="male">{t.male}</option><option value="female">{t.female}</option><option value="other">{t.other}</option><option value="not_specified">{t.not_specified}</option>
            </select>
          </label>
          <label>{t.birthDate}<input name="birthDate" type="date" defaultValue={player.birthDate?.toISOString().slice(0, 10) ?? ""} /></label>
          <label>{t.dominantHand}
            <select name="dominantHand" defaultValue={player.dominantHand}>
              <option value="right">{t.right}</option><option value="left">{t.left}</option><option value="ambidextrous">{t.ambidextrous}</option><option value="not_specified">{t.not_specified}</option>
            </select>
          </label>
          <label>{t.height}<input name="heightCm" type="number" defaultValue={player.heightCm ?? ""} /></label>
          <label>{t.weight}<input name="weightKg" type="number" step="0.1" defaultValue={String(player.weightKg ?? "")} /></label>
          <label>{t.racket}<input name="racketBrand" defaultValue={player.racketBrand ?? ""} /></label>
          <label className="check-line"><input name="showPhysicalPublic" type="checkbox" defaultChecked={player.showPhysicalPublic} /> {t.showPhysicalPublic}</label>
          {features.player_communications ? (
            <label className="check-line"><input name="receivesMatchCommunications" type="checkbox" defaultChecked={player.receivesMatchCommunications} /> {t.receiveMatchCommunications}</label>
          ) : null}
          {features.player_communications && isOwnProfile && player.user?.emailVerified ? (
            <label className="check-line"><input name="receivesCompetitionAlerts" type="checkbox" defaultChecked={player.user.receivesCompetitionAlerts} /> {t.receiveCompetitionAlerts}</label>
          ) : null}
          <button type="submit">{t.save}</button>
        </form>
        {player.userId ? (
          player.skillLevelConfirmed ? (
            <section className="admin-form">
              <h2>{t.skillQuestionnaire}</h2>
              <p className="success-message">{t.skillLevel}: {Number(player.skillLevel).toFixed(2)}</p>
              <p className="muted">{t.skillQuestionnaireClosed}</p>
              {isAdmin ? (
                <form action={reopenPlayerSkillQuestionnaireAction}>
                  <input type="hidden" name="playerId" value={player.id} />
                  <button type="submit">{t.reopenSkillQuestionnaire}</button>
                </form>
              ) : null}
            </section>
          ) : (
          <form className="admin-form" action={savePlayerSkillQuestionnaireAction}>
            <h2>{t.skillQuestionnaire}</h2>
            <input type="hidden" name="playerId" value={player.id} />
            <p className="warning-box">{t.skillQuestionnaireRequired}</p>
            <label>{t.skillFrequencyQuestion}
              <select name="weeklyFrequency" defaultValue="one" required>
                <option value="two_three">{t.skillFrequencyTwoThree}</option>
                <option value="rarely">{t.skillFrequencyRarely}</option>
                <option value="four_plus">{t.skillFrequencyFourPlus}</option>
                <option value="one">{t.skillFrequencyOne}</option>
              </select>
            </label>
            <label>{t.skillExperienceQuestion}
              <select name="squashExperience" defaultValue="less_one" required>
                <option value="one_three">{t.skillExperienceOneThree}</option>
                <option value="none">{t.skillExperienceNone}</option>
                <option value="three_plus">{t.skillExperienceThreePlus}</option>
                <option value="less_one">{t.skillExperienceLessOne}</option>
              </select>
            </label>
            <label>{t.skillCompetitionQuestion}
              <select name="competitionExperience" defaultValue="none" required>
                <option value="club">{t.skillCompetitionClub}</option>
                <option value="none">{t.skillCompetitionNone}</option>
                <option value="federated">{t.skillCompetitionFederated}</option>
                <option value="social">{t.skillCompetitionSocial}</option>
              </select>
            </label>
            <label>{t.skillTechniqueQuestion}
              <select name="technicalConfidence" defaultValue="basic" required>
                <option value="boast_drop">{t.skillTechniqueBoastDrop}</option>
                <option value="basic">{t.skillTechniqueBasic}</option>
                <option value="advanced">{t.skillTechniqueAdvanced}</option>
                <option value="drive_backhand">{t.skillTechniqueDriveBackhand}</option>
              </select>
            </label>
            <label>{t.skillTacticsQuestion}
              <select name="tacticalKnowledge" defaultValue="rules" required>
                <option value="patterns">{t.skillTacticsPatterns}</option>
                <option value="none">{t.skillTacticsNone}</option>
                <option value="philadelphia">{t.skillTacticsPhiladelphia}</option>
                <option value="rules">{t.skillTacticsRules}</option>
              </select>
            </label>
            <button type="submit">{t.calculateSkillLevel}</button>
          </form>
          )
        ) : null}
        {player.userId && (isAdmin || player.user?.credential) ? (
          <form className="admin-form" action={changePlayerPasswordAction}>
            <h2>{t.changePassword}</h2>
            <input type="hidden" name="playerId" value={player.id} />
            {!isAdmin ? <label>{t.currentPassword}<input name="currentPassword" type="password" autoComplete="current-password" required /></label> : null}
            <label>{t.newPassword}<input name="newPassword" type="password" autoComplete="new-password" minLength={8} required /></label>
            <label>{t.repeatNewPassword}<input name="confirmPassword" type="password" autoComplete="new-password" minLength={8} required /></label>
            <button type="submit">{isAdmin ? t.updatePassword : t.changePassword}</button>
          </form>
        ) : null}
        {isOwnProfile && !player.user?.credential ? (
          <Link className="back-link" href="/forgot-password">{t.setPasswordByEmail}</Link>
        ) : null}
        {isOwnProfile ? (
          <form className="admin-form" action={requestJoinClubAction}>
            <h2>{t.requestJoinClub}</h2>
            <input type="hidden" name="playerId" value={player.id} />
            {currentMembership ? (
              <p className="muted">{t.alreadyBelongsToClub}: {currentMembership.club.name} · {currentMembership.season.name}</p>
            ) : pendingJoinRequest ? (
              <p className="warning-box">{t.pendingClubJoinRequest}: {pendingJoinRequest.club.name}</p>
            ) : requestableClubs.length ? (
              <>
                <label>{t.club}
                  <select name="clubId" required>
                    <option value="">{t.selectClub}</option>
                    {requestableClubs.map((club) => (
                      <option key={club.id} value={club.id}>
                        {club.name}{club.managerUserId || club.managerPlayerId ? "" : ` · ${t.noManager}`}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit">{t.sendClubJoinRequest}</button>
              </>
            ) : (
              <p className="muted">{t.noClubsAvailableForJoinRequest}</p>
            )}
          </form>
        ) : null}
      </section>
    </main>
  );
}
