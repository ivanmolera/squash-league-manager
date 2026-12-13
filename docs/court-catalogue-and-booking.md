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

## Catalogue data

Source: the reviewed public derivatives and structured census used for Pistes Esquaix,
from its local `atlas/seed` directory. Only selected public photos and public centre
contact/location fields are exported. No audit documents, private photos or personal
contact details are imported. The private Viladecavalls court has no precise location.

The source contains 39 facilities with 85 usable squash courts. The import links
existing clubs explicitly by reviewed name aliases, preserves their IDs and sporting
history, and creates missing facilities. Existing records keep their managers,
address, booking settings and reservable court count. The census inventory is stored
separately (`census_courts`), including original labels and courts with alternative
uses. It is not automatically bound to reservation resource numbers.

The public catalogue is restricted to effectively active Catalunya clubs and excludes
facilities the census confirms have no usable squash courts. Other regions remain in
the database for historical results and existing relationships. Other active Catalunya
clubs not yet in the census are retained. The administrator's entity-management page
continues to list all entities.

Regenerate the sanitized catalogue and selected public assets:

```sh
node scripts/prepare-court-census.mjs /path/to/atlas /path/to/public-media
node scripts/import-court-census.mjs --dry-run
node scripts/import-court-census.mjs --apply
```

The import requires the existing DATABASE_URL. It does not activate booking for new
clubs, alter existing reservations or infer actual opening hours from an audit.

## Booking safeguards

Times are displayed only when the administrative booking feature is enabled and the
club has enabled SquashFlow reservations. They use the actual active reservations,
club closed dates, Europe/Madrid time, the existing 08:00-21:00 hourly schedule and
current/next-week booking horizon. Guests may consult times but cannot confirm.
Restricted clubs still require an eligible club member with an active player profile.
The server validates access and availability again when submitting. PostgreSQL's
existing exclusion constraint prevents simultaneous reservations of the same court.

No live reservation was created and no booking email was sent during visual checks.

## Still requiring club agreements

Real opening hours, prices, cancellation/refund policy and external calendar
synchronization must come from each club. A census proves a court exists, not that a
particular hour is available. Booking inventory should be reconciled with physical
court labels before enabling new centres. Payments and shared payments are not
implemented and are not represented as available.
