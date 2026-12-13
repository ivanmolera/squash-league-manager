# Catalogue and booking redesign

Reviewed on 2026-12-13 against the public Anybuddy squash catalogue:
https://www.anybuddyapp.com/en-fr/squash/

## Reference analysis

The observed public flow is location/date search, club cards with real court photos
and available times, then a short confirmation showing the court, duration, amount
and cancellation terms. The catalogue has time filters and an optional map. Clicking
a time preserves that choice when opening the club. The final payment was not
submitted, and no account was created. This review concerns the public interface,
not Anybuddy's private backend or scheduling integrations. No Anybuddy photos,
branding, code, reviews, prices or availability were copied.

SquashFlow adopts the search, photo-led catalogue, direct time selection and concise
confirmation, with its own teal/coral palette and existing light/dark themes. The
map is initially collapsed on mobile. Login is requested after selection; both
password login and Google login preserve the booking destination using an allowlist.

The home page samples up to four different clubs with online bookings enabled and
usable court inventory on every request. Disabling bookings hides the selection. Its totals
and link to the full catalogue still cover every eligible club. Catalogue cards
display the club's own crest when available. City photo attributions are linked
beside SquashFlow in the shared footer at `/photo-credits`.

The [Anybuddy open-match directory](https://www.anybuddyapp.com/en-fr/matchs)
informed the list, locality/date/type filters, map and propose/join flow at
`/open-matches`. SquashFlow uses its own proposal records and one available place
per singles match. Guests see public offers; only current members see restricted
ones. A competitive match displays the proposer's level, never personal contact
details. Both booking and proposal feature toggles must be enabled.

## Catalogue data

Source: the reviewed public derivatives and structured census used for Pistes Esquaix,
from its local `atlas/seed` directory. Only selected public photos and public centre
contact/location fields are exported. No audit documents, private photos or personal
contact details are imported. SquashFlow excludes both the private Viladecavalls court
and Centre Penitenciari Brians 2 without altering the source atlas.

After those exclusions, 37 clubs with 81 playable courts remain;
37 have curated court photography. The selectors in `data/court-photo-selection.json`
prioritize floor and court views; a missing photograph stays missing. The import links
existing clubs explicitly by reviewed name aliases, preserves their IDs and sporting
history, and creates missing facilities. Existing records keep their managers,
address and public/member access policy. The census inventory is stored
separately (`census_courts`), including original labels and courts with alternative
uses. Playable resources retain their original court numbers and display labels.

The public catalogue is restricted to effectively active Catalunya clubs and excludes
facilities the census confirms have no usable squash courts. Other regions remain in
the database for historical results and existing relationships. The alignment deactivates
out-of-scope clubs and non-Catalan federations without deleting them. Entity management
still lists these clubs, grouped by federation.

Regenerate the sanitized catalogue and selected public assets:

```sh
node scripts/prepare-court-census.mjs /path/to/atlas /path/to/public-media
node scripts/import-court-census.mjs --dry-run --align-catalogue --expect-playable=37
node scripts/import-court-census.mjs --apply --align-catalogue --expect-playable=37
```

The import requires DATABASE_URL. Explicit alignment enables bookings on playable clubs
and checks that no future reservation would lose its court. Ordinary metadata imports
preserve subsequent administrative changes on existing clubs.

## Booking safeguards

Times are displayed only when the administrative booking feature is enabled and the
club has enabled SquashFlow reservations. They use the actual active reservations,
club closed dates, Europe/Madrid time and the current/next-week booking horizon.
New bookings and match proposals occupy one 45-minute slot. Seventeen consecutive
slots fit between 08:00 and 21:00, from 08:00-08:45 to 20:00-20:45. Existing
reservations retain their stored times and block any overlapping new slot.
Guests may consult times but cannot confirm.
Restricted clubs still require an eligible club member with an active player profile.
The server validates access and availability again when submitting. PostgreSQL's
existing exclusion constraint prevents simultaneous reservations of the same court.

No live reservation was created and no booking email was sent during visual checks.

## Still requiring club agreements

Real opening hours, prices, cancellation/refund policy and external calendar
synchronization must come from each club. A census proves a court exists, not that a
particular hour is free of reservations made outside SquashFlow. Payments and shared payments are not
implemented and are not represented as available.
