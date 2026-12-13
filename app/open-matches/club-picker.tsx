"use client";

import { useRouter } from "next/navigation";
import { chooseMatchClub } from "./actions";

export function ClubPicker({ clubs, selectLabel, submitLabel }: {
  clubs: { id: string; label: string }[]; selectLabel: string; submitLabel: string;
}) {
  const router = useRouter();
  return <form className="match-filters" action={chooseMatchClub} id="pick-club" onSubmit={(event) => {
    const id = new FormData(event.currentTarget).get("clubId");
    if (!clubs.some(club => club.id === id)) return;
    event.preventDefault();
    router.push(`/clubs/${id}#reservas`);
  }}>
    <label>{selectLabel}<select required name="clubId" defaultValue=""><option value="" disabled>{selectLabel}</option>
      {clubs.map(c => <option value={c.id} key={c.id}>{c.label}</option>)}</select></label>
    <button type="submit" disabled={!clubs.length}>{submitLabel}</button>
  </form>;
}
