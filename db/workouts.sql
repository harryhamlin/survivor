-- Exercises and workouts are created by their owners in the application.
CREATE TABLE IF NOT EXISTS training_exercises (
  id text PRIMARY KEY,
  author_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_name text NOT NULL CHECK (btrim(author_name) <> ''),
  name text NOT NULL,
  focus text NOT NULL CHECK (focus IN ('Push', 'Pull', 'Legs', 'Core', 'PT', 'Cardio')),
  goals text[] NOT NULL CHECK (
    cardinality(goals) BETWEEN 1 AND 4 AND goals <@ ARRAY['Power', 'Strength', 'Endurance', 'Cardiovascular']
  ),
  muscle_groups text[] NOT NULL CHECK (
    cardinality(muscle_groups) > 0 AND muscle_groups <@ ARRAY[
      'Chest', 'Shoulders', 'Triceps', 'Biceps', 'Forearms', 'Lats', 'Upper back',
      'Lower back', 'Abs', 'Obliques', 'Glutes', 'Quads', 'Hamstrings', 'Calves',
      'Hip flexors', 'Adductors', 'Abductors'
    ]
  ),
  unit text NOT NULL CHECK (unit IN ('reps', 'seconds', 'minutes')),
  CONSTRAINT training_exercises_author_exercise UNIQUE (author_id, id)
);

-- Capture the performed sets with their names and units so history is a record of that day.
CREATE TABLE IF NOT EXISTS training_sessions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  submission_id uuid NOT NULL,
  workout_name text NOT NULL,
  performed_on date NOT NULL,
  notes text NOT NULL,
  movements jsonb NOT NULL,
  UNIQUE (user_id, submission_id)
);
CREATE INDEX IF NOT EXISTS training_sessions_user_date ON training_sessions (user_id, performed_on DESC, id DESC);

-- A week is planned on calendar dates. Locking makes its days available in the log.
CREATE TABLE IF NOT EXISTS training_plan_days (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  planned_on date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('Strength', 'Endurance', 'Rest')),
  locked boolean NOT NULL DEFAULT false,
  UNIQUE (user_id, planned_on) DEFERRABLE INITIALLY IMMEDIATE,
  UNIQUE (user_id, id)
);

-- Generated days keep their split and focus when traded within the week.
CREATE TABLE IF NOT EXISTS training_plan_modalities (
  day_id bigint PRIMARY KEY REFERENCES training_plan_days (id) ON DELETE CASCADE,
  modality text NOT NULL CHECK (modality IN ('full-body', 'push-pull-legs', 'push-pull-legs-glutes', 'full-body-lower')),
  strength_focus text
);

-- Keep the planned date stable when the performed date or the week's exercise order changes.
CREATE TABLE IF NOT EXISTS training_session_days (
  user_id integer NOT NULL,
  planned_on date NOT NULL,
  submission_id uuid NOT NULL,
  PRIMARY KEY (user_id, planned_on),
  UNIQUE (user_id, submission_id),
  FOREIGN KEY (user_id, submission_id) REFERENCES training_sessions (user_id, submission_id) ON DELETE CASCADE
);

-- A same-day legacy log can become editable after a week is locked, between releases.
-- Explicit links take precedence, including when the performed date has since changed.
CREATE OR REPLACE VIEW training_resolved_session_days AS
SELECT user_id, planned_on, submission_id FROM training_session_days
UNION ALL
(
  SELECT DISTINCT ON (s.user_id, s.performed_on) s.user_id, s.performed_on AS planned_on, s.submission_id
  FROM training_sessions s
  JOIN training_plan_days d ON d.user_id = s.user_id AND d.planned_on = s.performed_on AND d.locked
  WHERE split_part(s.workout_name, ' ', 1) = (ARRAY['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'])[extract(isodow FROM d.planned_on)::int]
    AND NOT EXISTS (SELECT 1 FROM training_session_days l WHERE l.user_id = s.user_id AND l.planned_on = d.planned_on)
    AND NOT EXISTS (SELECT 1 FROM training_session_days l WHERE l.user_id = s.user_id AND l.submission_id = s.submission_id)
  ORDER BY s.user_id, s.performed_on, s.id DESC
);

-- Persist any matches already available at migration time.
INSERT INTO training_session_days (user_id, planned_on, submission_id)
SELECT r.user_id, r.planned_on, r.submission_id FROM training_resolved_session_days r
WHERE NOT EXISTS (SELECT 1 FROM training_session_days l WHERE l.user_id = r.user_id AND l.planned_on = r.planned_on)
ON CONFLICT DO NOTHING;

-- An explicitly assigned Rest survives regeneration. Automatically spaced rest days stay flexible.
CREATE TABLE IF NOT EXISTS training_rest_assignments (
  day_id bigint PRIMARY KEY REFERENCES training_plan_days (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS training_plan_exercises (
  user_id integer NOT NULL,
  day_id bigint NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  exercise_id text NOT NULL,
  assigned boolean NOT NULL DEFAULT false,
  PRIMARY KEY (day_id, position),
  UNIQUE (day_id, exercise_id),
  FOREIGN KEY (user_id, day_id) REFERENCES training_plan_days (user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, exercise_id) REFERENCES training_exercises (author_id, id) ON DELETE CASCADE
);

-- Starter exercise library for the owner's account. Fixed ids make this a no-op on later deploys.
INSERT INTO training_exercises (id, author_id, author_name, name, focus, goals, muscle_groups, unit)
SELECT x.id, u.id, COALESCE(NULLIF(btrim(u.name), ''), 'Member ' || u.id), x.name, x.focus, x.goals, x.muscle_groups, x.unit
FROM users u
CROSS JOIN (VALUES
  ('lib-lunges', 'Lunges', 'Legs', ARRAY['Strength', 'Endurance'], ARRAY['Quads', 'Glutes', 'Hamstrings'], 'reps'),
  ('lib-bulgarian-split-squats', 'Bulgarian split squats', 'Legs', ARRAY['Strength', 'Endurance'], ARRAY['Quads', 'Glutes', 'Hamstrings', 'Adductors'], 'reps'),
  ('lib-hip-thrusts', 'Hip thrusts', 'Legs', ARRAY['Strength', 'Power'], ARRAY['Glutes', 'Hamstrings'], 'reps'),
  ('lib-pendulum-squats', 'Pendulum squats', 'Legs', ARRAY['Strength'], ARRAY['Quads', 'Glutes'], 'reps'),
  ('lib-cable-back-extensions', 'Cable back extensions', 'Core', ARRAY['Strength', 'Endurance'], ARRAY['Lower back', 'Glutes', 'Hamstrings'], 'reps'),
  ('lib-pull-ups', 'Pull-ups', 'Pull', ARRAY['Strength', 'Endurance'], ARRAY['Lats', 'Upper back', 'Biceps', 'Forearms'], 'reps'),
  ('lib-dips', 'Dips', 'Push', ARRAY['Strength', 'Endurance'], ARRAY['Chest', 'Triceps', 'Shoulders'], 'reps'),
  ('lib-overhead-barbell-press', 'Overhead barbell press', 'Push', ARRAY['Strength', 'Power'], ARRAY['Shoulders', 'Triceps', 'Upper back'], 'reps'),
  ('lib-standing-biceps-curls', 'Standing biceps curls', 'Pull', ARRAY['Strength'], ARRAY['Biceps', 'Forearms'], 'reps'),
  ('lib-preacher-dumbbell-curls', 'Preacher dumbbell curls', 'Pull', ARRAY['Strength'], ARRAY['Biceps'], 'reps'),
  ('lib-preacher-ez-bar-curls', 'Preacher EZ bar curls', 'Pull', ARRAY['Strength'], ARRAY['Biceps', 'Forearms'], 'reps'),
  ('lib-bayesian-cable-curls', 'Bayesian cable curls', 'Pull', ARRAY['Strength', 'Endurance'], ARRAY['Biceps'], 'reps'),
  ('lib-incline-dumbbell-curls', 'Incline dumbbell curls', 'Pull', ARRAY['Strength'], ARRAY['Biceps'], 'reps'),
  ('lib-seated-dumbbell-curls', 'Seated dumbbell curls', 'Pull', ARRAY['Strength'], ARRAY['Biceps', 'Forearms'], 'reps'),
  ('lib-reverse-grip-ez-bar-curls', 'Reverse grip EZ bar curls', 'Pull', ARRAY['Strength'], ARRAY['Forearms', 'Biceps'], 'reps'),
  ('lib-katana-triceps-extensions', 'Katana triceps extensions', 'Push', ARRAY['Strength', 'Endurance'], ARRAY['Triceps'], 'reps'),
  ('lib-triceps-pushdown-overhead-complex', 'Triceps pushdown / overhead extension complex', 'Push', ARRAY['Strength', 'Endurance'], ARRAY['Triceps'], 'reps'),
  ('lib-standing-ez-bar-triceps-extensions', 'Standing EZ bar triceps extensions', 'Push', ARRAY['Strength'], ARRAY['Triceps'], 'reps'),
  ('lib-ez-bar-triceps-extensions', 'EZ bar triceps extensions', 'Push', ARRAY['Strength'], ARRAY['Triceps'], 'reps'),
  ('lib-dumbbell-triceps-extensions', 'Dumbbell triceps extensions', 'Push', ARRAY['Strength'], ARRAY['Triceps'], 'reps'),
  ('lib-incline-dumbbell-press', 'Incline dumbbell press', 'Push', ARRAY['Strength'], ARRAY['Chest', 'Shoulders', 'Triceps'], 'reps'),
  ('lib-machine-chest-press', 'Machine chest press', 'Push', ARRAY['Strength', 'Endurance'], ARRAY['Chest', 'Shoulders', 'Triceps'], 'reps'),
  ('lib-chest-supported-rows', 'Chest-supported rows', 'Pull', ARRAY['Strength'], ARRAY['Upper back', 'Lats', 'Biceps'], 'reps'),
  ('lib-lateral-cable-raises', 'Lateral cable raises', 'Push', ARRAY['Strength', 'Endurance'], ARRAY['Shoulders'], 'reps'),
  ('lib-lateral-dumbbell-raises', 'Lateral dumbbell raises', 'Push', ARRAY['Strength', 'Endurance'], ARRAY['Shoulders'], 'reps'),
  ('lib-hip-abductors', 'Hip abductors', 'Legs', ARRAY['Strength', 'Endurance'], ARRAY['Abductors', 'Glutes'], 'reps'),
  ('lib-pec-deck', 'Pec deck', 'Push', ARRAY['Strength', 'Endurance'], ARRAY['Chest', 'Shoulders'], 'reps'),
  ('lib-single-arm-low-to-high-cable-fly', 'Single-arm low-to-high cable fly', 'Push', ARRAY['Strength', 'Endurance'], ARRAY['Chest', 'Shoulders'], 'reps'),
  ('lib-ghd-sit-ups', 'GHD sit-ups', 'Core', ARRAY['Strength', 'Endurance'], ARRAY['Abs', 'Hip flexors'], 'reps'),
  ('lib-ab-rollouts', 'Ab rollouts', 'Core', ARRAY['Strength'], ARRAY['Abs', 'Obliques', 'Lats'], 'reps'),
  ('lib-toes-to-bar', 'Toes to bar', 'Core', ARRAY['Strength', 'Endurance'], ARRAY['Abs', 'Hip flexors', 'Lats', 'Forearms'], 'reps'),
  ('lib-chest-to-bar-pull-ups', 'Chest-to-bar pull-ups', 'Pull', ARRAY['Power', 'Strength', 'Endurance'], ARRAY['Lats', 'Upper back', 'Biceps', 'Forearms'], 'reps'),
  ('lib-box-jumps', 'Box jumps', 'Legs', ARRAY['Power'], ARRAY['Quads', 'Glutes', 'Calves'], 'reps'),
  ('lib-broad-jumps', 'Broad jumps', 'Legs', ARRAY['Power'], ARRAY['Glutes', 'Quads', 'Hamstrings', 'Calves'], 'reps'),
  ('lib-medicine-ball-throws', 'Medicine ball throws', 'Core', ARRAY['Power'], ARRAY['Abs', 'Obliques', 'Shoulders'], 'reps'),
  ('lib-sled-push', 'Sled push', 'Legs', ARRAY['Power', 'Strength', 'Endurance', 'Cardiovascular'], ARRAY['Quads', 'Glutes', 'Calves'], 'seconds'),
  ('lib-one-arm-ring-rows', 'One-arm ring rows', 'Pull', ARRAY['Strength', 'Endurance'], ARRAY['Upper back', 'Lats', 'Biceps', 'Obliques'], 'reps'),
  ('lib-smith-machine-barbell-press', 'Smith machine barbell press', 'Push', ARRAY['Strength'], ARRAY['Chest', 'Shoulders', 'Triceps'], 'reps'),
  ('lib-barbell-power-cleans', 'Barbell power cleans', 'Legs', ARRAY['Power'], ARRAY['Quads', 'Glutes', 'Hamstrings', 'Upper back', 'Calves'], 'reps'),
  ('lib-leg-extensions', 'Leg extensions', 'Legs', ARRAY['Strength', 'Endurance'], ARRAY['Quads'], 'reps'),
  ('lib-lat-pulldowns', 'Lat pulldowns', 'Pull', ARRAY['Strength'], ARRAY['Lats', 'Upper back', 'Biceps'], 'reps'),
  ('lib-cable-reverse-fly', 'Cable reverse fly', 'Pull', ARRAY['Strength', 'Endurance'], ARRAY['Upper back', 'Lats', 'Shoulders'], 'reps'),
  ('lib-cable-rows', 'Cable rows', 'Pull', ARRAY['Strength'], ARRAY['Upper back', 'Lats', 'Biceps'], 'reps'),
  ('lib-single-arm-cable-pulldowns', 'Single-arm cable pulldowns', 'Pull', ARRAY['Strength', 'Endurance'], ARRAY['Lats', 'Biceps'], 'reps'),
  ('lib-biking', 'Biking', 'Cardio', ARRAY['Endurance', 'Cardiovascular'], ARRAY['Quads', 'Hamstrings', 'Glutes', 'Calves'], 'minutes'),
  ('lib-running', 'Running', 'Cardio', ARRAY['Endurance', 'Cardiovascular'], ARRAY['Quads', 'Hamstrings', 'Glutes', 'Calves'], 'minutes'),
  ('lib-banded-lateral-walks', 'Banded lateral walks', 'PT', ARRAY['Endurance'], ARRAY['Abductors', 'Glutes'], 'reps'),
  ('lib-clamshells', 'Clamshells', 'PT', ARRAY['Endurance'], ARRAY['Abductors', 'Glutes'], 'reps'),
  ('lib-box-step-downs', 'Box step-downs', 'PT', ARRAY['Strength', 'Endurance'], ARRAY['Quads', 'Glutes'], 'reps')
) AS x(id, name, focus, goals, muscle_groups, unit)
WHERE lower(u.email) = 'harryhamlin@gmail.com'
ON CONFLICT (id) DO NOTHING;
