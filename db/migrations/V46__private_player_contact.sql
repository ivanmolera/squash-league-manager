ALTER TABLE players ALTER COLUMN show_contact_public SET DEFAULT false;
UPDATE players SET show_contact_public = false WHERE show_contact_public;
ALTER TABLE players ADD CONSTRAINT players_contact_is_private CHECK (NOT show_contact_public);

-- Older automatic profiles could copy the login email into the public surname.
UPDATE players p SET last_name = ''
FROM app_users u WHERE p.user_id = u.id AND lower(trim(p.last_name)) = lower(u.email);
