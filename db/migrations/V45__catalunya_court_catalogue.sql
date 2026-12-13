ALTER TABLE clubs
  ADD COLUMN census_id varchar(16) UNIQUE,
  ADD COLUMN census_available_courts integer CHECK (census_available_courts >= 0),
  ADD COLUMN court_photos jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE census_courts (
  club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  source_id varchar(32) NOT NULL,
  name text NOT NULL,
  availability varchar(16) NOT NULL CHECK (availability IN ('full', 'partial', 'none', 'unknown')),
  PRIMARY KEY (club_id, source_id)
);
