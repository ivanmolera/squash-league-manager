CREATE FUNCTION check_court_reservation_duration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.starts_at = OLD.starts_at AND NEW.ends_at = OLD.ends_at THEN RETURN NEW; END IF;
  END IF;
  IF NEW.ends_at <> NEW.starts_at + interval '45 minutes' THEN
    RAISE EXCEPTION 'New court reservations must last 45 minutes' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- Existing tickets keep their original interval, including when cancelled or checked in.
CREATE TRIGGER check_court_reservation_duration BEFORE INSERT OR UPDATE OF starts_at, ends_at
  ON court_reservations FOR EACH ROW EXECUTE FUNCTION check_court_reservation_duration();
