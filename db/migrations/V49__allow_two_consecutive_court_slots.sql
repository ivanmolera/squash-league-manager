CREATE OR REPLACE FUNCTION check_court_reservation_duration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.starts_at = OLD.starts_at AND NEW.ends_at = OLD.ends_at THEN RETURN NEW; END IF;
  END IF;
  IF NEW.ends_at NOT IN (NEW.starts_at + interval '45 minutes', NEW.starts_at + interval '90 minutes') THEN
    RAISE EXCEPTION 'New court reservations must last 45 or 90 minutes' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
