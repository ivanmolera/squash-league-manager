DO $$
DECLARE
  target clubs%ROWTYPE;
  ref record;
  in_use boolean;
BEGIN
  SELECT * INTO target FROM clubs
    WHERE census_id = 'x00' AND name = 'Centre Penitenciari Brians 2' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF target.manager_user_id IS NOT NULL OR target.manager_player_id IS NOT NULL THEN
    RAISE EXCEPTION 'Brians 2 has a manager; review before removal';
  END IF;

  -- Some sporting snapshots have database foreign keys but no inverse Prisma relation.
  FOR ref IN SELECT c.conrelid::regclass AS relation, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'clubs'::regclass AND c.conrelid <> 'census_courts'::regclass
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1)', ref.relation, ref.col)
      INTO in_use USING target.id;
    IF in_use THEN RAISE EXCEPTION 'Brians 2 is referenced by %; review before removal', ref.relation; END IF;
  END LOOP;

  DELETE FROM clubs WHERE id = target.id; -- Only its census courts can cascade.
END $$;
