// Run after npm run build with a disposable local PostgreSQL database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import bcrypt from "bcryptjs";
import pg from "pg";
import { createRequestHandler } from "react-router";

const url = process.env.TRAINING_TEST_DATABASE_URL;
test("training routes share accounts and the exercise library, keep plans private and save performed sets once", {
  skip: !url && "Set TRAINING_TEST_DATABASE_URL to a disposable local database",
}, async () => {
  const db = new URL(url);
  assert.equal(db.hostname, "localhost");
  const schema = "training_test_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Pool({ connectionString: url });
  db.searchParams.set("options", "-c search_path=" + schema);
  const pool = new pg.Pool({ connectionString: db.href });
  process.env.DATABASE_URL = db.href;
  process.env.SESSION_SECRET = "workout-test-only";
  const host = "https://workouts.torchsnuffers.com";
  try {
    await admin.query("CREATE SCHEMA " + schema);
    await pool.query(await readFile("db/schema.sql", "utf8"));
    const migration = await readFile("db/workouts.sql", "utf8");
    await pool.query(migration);
    await pool.query(migration);
    assert.equal((await pool.query("SELECT id FROM training_exercises")).rowCount, 0);
    const { rows: [creator, otherUser] } = await pool.query(
      "INSERT INTO users (email, name, password_hash) VALUES ('a@example.test', 'Alex', $1), ('b@example.test', 'Sam', $1) RETURNING id",
      [await bcrypt.hash("demo-pass", 4)],
    );
    const handle = createRequestHandler(await import("../build/server/index.js"), "production");
    const get = (path, cookie = "") => handle(new Request(host + path, { headers: { Cookie: cookie } }));
    const post = (path, form, cookie = "") => handle(new Request(host + path, {
      method: "POST", headers: { Cookie: cookie, Origin: host }, body: new URLSearchParams(form),
    }));
    assert.equal((await get("/")).headers.get("Location"), "/workouts");
    assert.equal((await handle(new Request("https://torchsnuffers.com/"))).status, 200);
    assert.equal((await get("/workouts")).headers.get("Location"), "/workouts/sign-in?next=%2Fworkouts");
    assert.match((await get("/workouts/log")).headers.get("Location"), /sign-in/);
    const login = async email => {
      const response = await post("/workouts/sign-in?next=/workouts/log", { email, password: "demo-pass" });
      assert.equal(response.headers.get("Location"), "/workouts/log");
      return response.headers.get("set-cookie").split(";")[0];
    };
    const a = await login("a@example.test"), b = await login("b@example.test");
    assert.equal((await get("/workouts", a)).headers.get("Location"), "/workouts/log");
    assert.match(await (await get("/workouts/weekly-plan", a)).text(), /Add your first exercise/);
    assert.match(await (await get("/workouts/log", a)).text(), /No week locked in/);
    const lift = {
      name: "Test lift", focus: "Push", muscle_groups: "Chest", goals: "Power", unit: "reps",
      author_id: String(otherUser.id), author_name: "Forged name",
    };
    for (const invalid of [{ focus: "Upper body" }, { goals: "" }, { goals: "Unknown" }, { muscle_groups: "" }, { muscle_groups: "Unknown" }]) {
      assert.equal((await post("/workouts/exercises/new", { ...lift, ...invalid }, a)).status, 400);
    }
    const form = new URLSearchParams(lift);
    form.append("muscle_groups", "Triceps");
    form.append("goals", "Endurance");
    form.append("goals", "Power");
    const badGoals = new URLSearchParams(form);
    badGoals.append("goals", "Unknown");
    assert.equal((await post("/workouts/exercises/new", badGoals, a)).status, 400);
    assert.equal((await post("/workouts/exercises/new?next=weekly-plan", form, a)).headers.get("Location"), "/workouts/weekly-plan");
    const { rows: [exercise] } = await pool.query("SELECT * FROM training_exercises WHERE name = 'Test lift'");
    assert.equal(exercise.author_id, creator.id);
    assert.equal(exercise.author_name, "Alex");
    assert.equal(exercise.focus, "Push");
    assert.deepEqual(exercise.goals, ["Power", "Endurance"]);
    for (const removed of ["goal", "equipment", "cue"]) assert.ok(!(removed in exercise));
    assert.deepEqual(exercise.muscle_groups, ["Chest", "Triceps"]);
    await pool.query("UPDATE users SET name = 'New name' WHERE id = $1", [creator.id]);
    const library = await (await get("/workouts/exercises", a)).text();
    assert.match(library, /Alex/);
    assert.doesNotMatch(library, /Forged name/);
    assert.match(await (await get("/workouts/exercises", b)).text(), /Test lift/);
    assert.doesNotMatch(await (await get("/workouts/exercises")).text(), /Test lift/);
    for (const label of ["Push", "Chest, Triceps", "Power, Endurance", "Alex"]) assert.ok(library.includes(label));
    await pool.query(migration);
    assert.equal((await pool.query("SELECT id FROM training_exercises")).rowCount, 1);
    const weeklyPath = "/workouts/weekly-plan";
    const today = new Date().toISOString().slice(0, 10);
    const shift = days => new Date(Date.parse(today) + days * 864e5).toISOString().slice(0, 10);
    const weekdayOffset = (new Date(today).getUTCDay() + 6) % 7;
    const week = shift(-weekdayOffset);
    const pastFriday = shift(-weekdayOffset - 3);
    const { rows: [past] } = await pool.query(
      "INSERT INTO training_plan_days (user_id, planned_on, kind, locked) VALUES ($1,$2,'Strength',true) RETURNING id",
      [creator.id, pastFriday]);
    await assert.rejects(pool.query("INSERT INTO training_plan_exercises VALUES ($1,$2,2,$3,true)", [otherUser.id, past.id, exercise.id]),
      e => e.code === "23503");
    await pool.query("INSERT INTO training_plan_exercises VALUES ($1,$2,1,$3,true)", [creator.id, past.id, exercise.id]);
    const plan = (fields, cookie = a) => {
      const form = new URLSearchParams(fields);
      form.set("week", week);
      return post(weeklyPath, form, cookie);
    };
    const readWeek = async (lockedOnly = false) => (await pool.query(
      `SELECT to_char(d.planned_on, 'YYYY-MM-DD') AS date, extract(isodow FROM d.planned_on)::int AS day,
         p.position, p.exercise_id AS id, p.assigned
       FROM training_plan_days d JOIN training_plan_exercises p ON p.day_id = d.id
       WHERE d.user_id = $1 AND d.planned_on BETWEEN $2 AND $2::date + 6 AND (NOT $3 OR d.locked)
       ORDER BY d.planned_on, p.position`, [creator.id, week, lockedOnly])).rows;
    const readDays = async () => (await pool.query(
      `SELECT kind, locked FROM training_plan_days WHERE user_id = $1 AND planned_on BETWEEN $2 AND $2::date + 6
       ORDER BY planned_on`, [creator.id, week])).rows;
    const add = (day, exercise, cookie) => plan({ intent: "add", day, exercise }, cookie);
    const switchTo = (day, exercise, replacement) => plan({ intent: "switch", day, exercise, replacement });
    assert.deepEqual(await readDays(), []);
    assert.match((await get(weeklyPath)).headers.get("Location"), /sign-in/);
    assert.equal((await add(1, "missing", b)).status, 400);
    assert.equal((await add(8, exercise.id)).status, 400);
    assert.equal((await post(weeklyPath, { week: shift(-weekdayOffset + 1), intent: "add", day: 1, exercise: exercise.id }, a)).status, 400);
    const futureWeek = shift(35 - weekdayOffset);
    const futurePlanner = weeklyPath + "?week=" + futureWeek;
    assert.equal((await get(weeklyPath + "?week=2026-02-30", a)).status, 400);
    assert.equal((await post(futurePlanner, { week: futureWeek, intent: "add", day: 1, exercise: exercise.id }, a)).headers.get("Location"), futurePlanner);
    assert.match(await (await get(weeklyPath + "?week=" + shift(38 - weekdayOffset), a)).text(), /aria-haspopup="dialog">Test lift/);
    assert.equal((await post(futurePlanner, { week: futureWeek, intent: "lock" }, a)).headers.get("Location"), "/workouts/log?week=" + futureWeek);
    const futureLog = await (await get("/workouts/log?week=" + futureWeek, a)).text();
    assert.match(futureLog, /Log Monday workout/);
    for (const [href, label] of [["?week=" + shift(28 - weekdayOffset), "Previous"], ["", "Current"], ["?week=" + shift(42 - weekdayOffset), "Next"]]) {
      assert.match(futureLog, new RegExp(`href="/workouts/log${href.replace("?", "\\?")}"[^>]*>${label} week<`));
    }
    assert.doesNotMatch(await (await get("/workouts/log?week=" + futureWeek, b)).text(), /Log Monday workout/);
    const otherPlanner = await (await get(futurePlanner, b)).text();
    assert.match(otherPlanner, /name="pick" value="[^"]+"\/>Test lift/);
    assert.doesNotMatch(otherPlanner, /aria-haspopup="dialog">Test lift/);
    // Another member can plan with a shared exercise in their own week.
    const laterWeek = shift(70 - weekdayOffset);
    assert.equal((await post(weeklyPath + "?week=" + laterWeek, { week: laterWeek, intent: "add", day: 1, exercise: exercise.id }, b)).status, 302);
    assert.match(await (await get(weeklyPath + "?week=" + laterWeek, b)).text(), /aria-haspopup="dialog">Test lift/);
    assert.doesNotMatch(await (await get(weeklyPath + "?week=" + laterWeek, a)).text(), /aria-haspopup="dialog">Test lift/);
    assert.equal((await plan({intent: "lock"})).status, 400);
    assert.deepEqual(await readDays(), []);
    assert.equal((await add(1, exercise.id)).headers.get("Location"), weeklyPath + "?week=" + week);
    assert.equal((await add(1, exercise.id)).status, 400);
    await pool.query(migration);
    assert.equal((await readWeek()).length, 1);
    assert.doesNotMatch(await (await get(weeklyPath, b)).text(), /aria-haspopup="dialog">Test lift/);
    assert.equal((await plan({intent: "remove", day: 1, exercise: exercise.id})).status, 302);
    assert.deepEqual(await readWeek(), []);

    for (const [name, focus, group] of [
      ["Other press", "Push", "Chest"], ["Triceps extension", "Push", "Triceps"],
      ["Row", "Pull", "Lats"], ["Curl", "Pull", "Biceps"], ["Squat", "Legs", "Quads"],
      ["Plank", "Core", "Abs"], ["Bridge", "Legs", "Glutes"], ["Bike", "Cardio", "Quads"],
    ]) {
      await pool.query(`INSERT INTO training_exercises (id, author_id, author_name, name, focus, goals, muscle_groups, unit)
        VALUES ($1,$2,'Alex',$1,$3,ARRAY['Strength'],ARRAY[$4::text],'reps')`, [name, creator.id, focus, group]);
    }
    const split = { intent: "generate", strength_days: "5", endurance_days: "1" };
    const readSplit = async () => (await pool.query(
      `SELECT extract(isodow FROM d.planned_on)::int AS day, m.strength_focus AS focus,
         ARRAY(SELECT e.focus FROM training_plan_exercises p JOIN training_exercises e ON e.id = p.exercise_id
           WHERE p.day_id = d.id ORDER BY p.position) AS exercises
       FROM training_plan_days d JOIN training_plan_modalities m ON m.day_id = d.id
       WHERE d.user_id = $1 AND d.planned_on BETWEEN $2 AND $2::date + 6 AND d.kind = 'Strength'
       ORDER BY d.planned_on`, [creator.id, week])).rows;
    for (const [modality, rotation] of [
      ["push-pull-legs", ["Push", "Pull", "Legs", "Push", "Pull"]],
      ["push-pull-legs-glutes", ["Push", "Pull", "Legs", "Glutes", "Push"]],
    ]) {
      assert.equal((await plan({ ...split, modality })).status, 302);
      const workouts = await readSplit();
      assert.deepEqual(workouts.map(w => w.focus), rotation);
      for (const workout of workouts) {
        assert.ok(workout.exercises.length);
        assert.ok(workout.exercises.every(f => f === (workout.focus === "Glutes" ? "Legs" : workout.focus)));
        if (workout.focus === "Glutes") {
          assert.deepEqual((await readWeek()).filter(e => e.day === workout.day).map(e => e.id), ["Bridge"]);
        }
        if (workout.focus === "Legs") {
          const legIds = (await readWeek()).filter(e => e.day === workout.day).map(e => e.id);
          assert.deepEqual(legIds, modality === "push-pull-legs" ? ["Squat", "Bridge"] : ["Squat"]);
        }
      }
      const html = await (await get(weeklyPath, a)).text();
      assert.match(html, new RegExp(`<option value="${modality}" selected=""`));
      assert.equal((await plan({ intent: "swap-days", day: workouts[0].day, with: workouts[1].day })).status, 302);
      assert.deepEqual((await readSplit()).slice(0, 2).map(d => d.focus), ["Pull", "Push"]);
    }
    // A dated assignment can sit outside its split. Undated picks prefer a matching day.
    assert.equal((await add(1, "Plank")).status, 302);
    assert.equal((await plan({ ...split, modality: "push-pull-legs", pick: exercise.id })).status, 302);
    const pickedDays = await readSplit();
    assert.equal(pickedDays[0].day, 1);
    assert.ok(pickedDays[0].exercises.includes("Core"));
    assert.ok(pickedDays[0].exercises.includes("Push"));
    const pickedLift = (await readWeek()).find(e => e.id === exercise.id);
    assert.equal(pickedDays.find(d => d.day === pickedLift?.day)?.focus, "Push");
    assert.equal((await plan({ intent: "remove", day: 1, exercise: "Plank" })).status, 302);
    await pool.query(`INSERT INTO training_exercises (id,author_id,author_name,name,focus,goals,muscle_groups,unit)
      VALUES ('Lunge',$1,'Alex','Lunge','Legs',ARRAY['Strength'],ARRAY['Quads'],'reps'),
             ('Hip thrust',$1,'Alex','Hip thrust','Legs',ARRAY['Strength'],ARRAY['Glutes'],'reps')`, [creator.id]);
    assert.equal((await plan({ ...split, modality: "full-body-lower", strength_days: "1" })).status, 302);
    const [lower] = await readSplit();
    assert.deepEqual(lower.exercises, ["Legs", "Legs", "Legs", "Legs", "Push", "Pull"]);
    const lowerIds = (await readWeek()).filter(e => e.day === lower.day).map(e => e.id);
    assert.deepEqual(lowerIds.slice(0, 2).sort(), ["Lunge", "Squat"]);
    assert.deepEqual(lowerIds.slice(2, 4).sort(), ["Bridge", "Hip thrust"]);
    assert.equal((await plan({ ...split, modality: "invalid" })).status, 400);
    assert.deepEqual(await readSplit(), [lower]);
    await pool.query("DELETE FROM training_exercises WHERE author_id = $1 AND id IN ('Lunge','Hip thrust')", [creator.id]);
    assert.equal((await plan({ ...split, modality: "full-body", strength_days: "0", endurance_days: "0" })).status, 302);
    assert.equal((await add(1, exercise.id)).status, 302);
    assert.equal((await add(3, "Bike")).status, 302);
    const planner = await (await get(weeklyPath, a)).text();
    for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]) {
      assert.ok(planner.includes('aria-label="Add an exercise to ' + day + '">Add exercise</button>'));
    }
    assert.match(planner, /name="pick"/);
    assert.doesNotMatch(planner, /name="source"|Add an exercise to a day this week|Assign exercises to weekdays|Rest days \(optional\)/);
    assert.equal((await add(2, "rest")).status, 302);
    assert.equal((await add(5, "Bridge")).status, 302);
    assert.equal((await add(5, "Plank")).status, 302);
    const saved = await readWeek();
    const fill = { intent: "generate", strength_days: "2", endurance_days: "1" };
    for (const extra of [{ strength_days: "7" }, { strength_days: "0" }, { endurance_days: "0" },
      { pick: "missing" }, { strength_days: "6" }]) {
      assert.equal((await plan({...fill, ...extra})).status, 400);
      assert.deepEqual(await readWeek(), saved);
    }
    assert.equal((await plan(fill)).status, 302);
    const filled = await readWeek();
    assert.deepEqual(filled.filter(e => e.day === 1).slice(5).map(e => e.id).sort(), ["Bridge", "Plank"]);
    assert.deepEqual(filled.filter(e => e.day === 5 && e.assigned).map(e => e.id), ["Bridge", "Plank"]);
    assert.deepEqual(filled.filter(e => e.day === 3).map(e => e.id), ["Bike"]);
    assert.ok(filled.some(e => e.day === 1 && e.id === exercise.id));
    assert.equal((await readDays())[1].kind, "Rest");
    assert.deepEqual(filled.filter(e => e.day === 5).map(e => e.id),
      ["Other press", "Triceps extension", "Row", "Curl", "Squat", "Bridge", "Plank"]);
    const swapDays = (day, other) => plan({ intent: "swap-days", day, with: other });
    assert.equal((await swapDays(2,4)).status, 302);
    assert.equal((await plan({ ...fill, strength_days: "5" })).status, 302);
    assert.equal((await readDays())[3].kind, "Rest");
    assert.equal((await readDays())[1].kind, "Strength");
    assert.equal((await plan({ intent: "remove", day: 4, exercise: "rest" })).status, 302);
    assert.equal((await plan({ ...fill, strength_days: "6" })).status, 302);
    assert.equal((await readDays())[3].kind, "Strength");
    assert.equal((await add(2, "rest")).status, 302);
    assert.ok(!(await readWeek()).some(e => e.day === 2));
    assert.equal((await plan(fill)).status, 302);
    const beforeSwap = await readWeek();
    assert.equal((await swapDays(1,1)).status, 400);
    assert.equal((await swapDays(3,5)).status, 302);
    assert.deepEqual((await readWeek()).filter(e => e.day === 3).map(e => e.id), beforeSwap.filter(e => e.day === 5).map(e => e.id));
    assert.equal((await readDays())[4].kind, "Endurance");
    assert.equal((await swapDays(3,5)).status, 302);
    assert.deepEqual(await readWeek(), beforeSwap);
    assert.equal((await switchTo(1, exercise.id, "missing")).status, 400);
    assert.equal((await switchTo(1, exercise.id, "Squat")).status, 400);
    assert.equal((await switchTo(1, exercise.id, "Other press")).status, 302);
    assert.equal((await switchTo(5, "Bridge", "rest")).status, 302);
    assert.equal((await readDays())[4].kind, "Rest");
    assert.equal((await add(5, "Plank")).status, 302);
    const edits = await Promise.all([add(5, "Bridge"), plan(fill)]);
    assert.ok(edits.every(response => response.status === 302));
    assert.ok((await readWeek()).some(e => e.id === "Bridge" && e.assigned && e.day === 5));
    assert.deepEqual(await readWeek(true), []);
    assert.equal((await get("/workouts/log/" + week, a)).status, 404);
    const planBeforeLock = await readWeek();
    assert.equal((await plan({intent: "lock"})).headers.get("Location"), "/workouts/log?week=" + week);
    assert.equal((await plan({intent: "lock"})).status, 302);
    const lockedRows = () => readWeek(true);
    const locked = await lockedRows();
    assert.deepEqual(locked, planBeforeLock);
    const days = await readDays();
    assert.equal(days.length, 7);
    assert.ok(days.every(d => d.locked));
    assert.match(await (await get("/workouts/log", a)).text(), /Week of/);
    assert.match(await (await get(weeklyPath, a)).text(), /Open this week in the training log/);
    assert.equal((await pool.query("SELECT exercise_id FROM training_plan_exercises WHERE day_id = $1", [past.id])).rows[0].exercise_id, exercise.id);
    assert.equal((await get("/workouts/log/" + pastFriday, a)).status, 200);

    const day = locked[0];
    const dayPath = "/workouts/log/" + day.date;
    assert.equal((await get(dayPath, b)).status, 404);
    assert.equal((await get("/workouts/log/2026-02-30", a)).status, 404);
    assert.match(await (await get(dayPath, a)).text(), new RegExp(day.id));
    await pool.query(`INSERT INTO training_exercises (id, author_id, author_name, name, focus, goals, muscle_groups, unit)
      VALUES ('Swap lift',$1,'Alex','Swap lift','Push',ARRAY['Strength'],ARRAY['Chest'],'reps'),
             ('Other user lift',$2,'Sam','Other user lift','Push',ARRAY['Strength'],ARRAY['Chest'],'reps')`, [creator.id, otherUser.id]);
    const swap = { intent: "swap", position: String(day.position), exercise: "Swap lift" };
    assert.equal((await post(dayPath, { ...swap, exercise: "missing" }, a)).status, 400);
    assert.match(await (await get(dayPath, a)).text(), />Other user lift</);
    assert.equal((await post(dayPath, swap, b)).status, 400);
    assert.equal((await post(dayPath, swap, a)).status, 200);
    assert.equal((await post(dayPath, { intent: "add", exercise: "Swap lift" }, a)).status, 400);
    assert.equal((await lockedRows()).find(r => r.date === day.date && r.position === day.position).id, "Swap lift");
    assert.equal((await readWeek()).find(e => e.date === day.date && e.position === day.position).id, "Swap lift");
    assert.equal((await post(dayPath, { intent: "add", exercise: day.id }, a)).status, 200);
    const added = (await lockedRows()).filter(r => r.date === day.date).at(-1);
    assert.equal(added.id, day.id);
    assert.equal((await post(dayPath, { intent: "remove", position: String(added.position) }, a)).status, 200);
    assert.ok(!(await lockedRows()).some(r => r.date === day.date && r.id === day.id));

    const p = day.position;
    const fields = async path => {
      const html = await (await get(path, a)).text();
      return new Map([...html.matchAll(/<input\b[^>]*>/g)].map(([tag]) =>
        [tag.match(/ name="([^"]+)"/)?.[1], tag.match(/ value="([^"]*)"/)?.[1] ?? ""]));
    };
    const fresh = await fields(dayPath);
    assert.equal(fresh.get(`quantity-${p}-1`), "");
    assert.ok(!fresh.has(`quantity-${p}-2`));
    const session = { intent: "record", submission: randomUUID(), date: shift(-8), notes: "First session",
      ["exercise-" + p]: "Swap lift", [`quantity-${p}-1`]: "8", [`weight-${p}-1`]: "12.5", [`quantity-${p}-3`]: "6" };
    assert.equal((await post(dayPath, { ...session, date: "2026-02-30" }, a)).status, 400);
    assert.equal((await post(dayPath, { ...session, ["exercise-" + p]: day.id }, a)).status, 400);
    assert.equal((await post(dayPath, session, b)).status, 404);
    const saves = await Promise.all([post(dayPath, session, a), post(dayPath, { ...session, submission: randomUUID() }, a)]);
    assert.ok(saves.every(r => r.headers.get("Location") === "/workouts/log"));
    const { rows: sessions } = await pool.query("SELECT id, workout_name, movements FROM training_sessions");
    assert.equal(sessions.length, 1);
    assert.match(sessions[0].workout_name, /^\w+day strength$/);
    assert.deepEqual(sessions[0].movements, [{ exercise_id: "Swap lift", name: "Swap lift", author_name: "Alex", unit: "reps", sets: [{ quantity: 8, weight: 12.5 }, { quantity: 6, weight: null }] }]);
    // Older sessions had no exercise ID. They still prefill an unambiguous match.
    await pool.query("UPDATE training_sessions SET movements = movements #- '{0,exercise_id}'");
    assert.equal((await post(dayPath, { ...session, submission: randomUUID(), date: shift(8), [`quantity-${p}-1`]: "50" }, a)).status, 302);
    const repeat = await fields(dayPath);
    assert.equal(repeat.get(`quantity-${p}-1`), "8");
    assert.equal(repeat.get(`weight-${p}-1`), "12.5");
    assert.equal(repeat.get(`quantity-${p}-2`), "6");
    assert.equal(repeat.get(`weight-${p}-2`), "");
    assert.ok(!repeat.has(`quantity-${p}-3`));

    const editPage = await (await get(dayPath, a)).text();
    assert.match(editPage, />Update log</);
    assert.match(editPage, /First session<\/textarea>/);
    assert.equal(repeat.get("date"), session.date);
    assert.equal(repeat.get("intent"), "update");
    assert.match(await (await get("/workouts/log", a)).text(), /Update log for Monday/);
    // Plan edits after logging must not lose the saved movement or prefill skipped exercises.
    assert.equal((await post(dayPath, { intent: "remove", position: String(p) }, a)).status, 200);
    const updateFields = await fields(dayPath);
    assert.equal(updateFields.get("exercise-1"), "Swap lift");
    assert.equal(updateFields.get("quantity-1-1"), "8");
    assert.ok(!updateFields.get("quantity-2-1"));
    const update = { intent: "update", date: shift(-2), notes: "Corrected session",
      "exercise-1": "Swap lift", "quantity-1-1": "10", "weight-1-1": "15" };
    assert.equal((await post(dayPath, { ...update, "quantity-1-1": "0" }, a)).status, 400);
    assert.equal((await post(dayPath, update, b)).status, 404);
    assert.equal((await post(dayPath, update, a)).headers.get("Location"), "/workouts/log");
    // An old first-save request must not recreate the session or undo a later edit.
    assert.equal((await post(dayPath, session, a)).status, 302);
    const {rows: updated} = await pool.query("SELECT id, notes, movements FROM training_sessions WHERE user_id = $1", [creator.id]);
    assert.equal(updated.length, 1);
    assert.equal(updated[0].id, sessions[0].id);
    assert.equal(updated[0].notes, "Corrected session");
    assert.deepEqual(updated[0].movements[0].sets, [{quantity: 10, weight: 15}]);
    assert.equal((await fields(dayPath)).get("date"), update.date);

    const bike = locked.find(e => e.id === "Bike");
    const bikePath = "/workouts/log/" + bike.date;
    const first = bike.position + "-1", second = bike.position + "-2";
    const cardio = { intent: "record", submission: randomUUID(), date: bike.date,
      ["exercise-" + bike.position]: "Bike", ["time-" + first]: "12.5", ["watts-" + first]: "180", ["time-" + second]: "5" };
    const newCardio = await fields(bikePath);
    assert.equal(newCardio.get("time-" + first), "");
    assert.ok(!newCardio.has("time-" + second));
    assert.ok(!newCardio.has("weight-" + first) && !newCardio.has("quantity-" + first));
    for (const invalid of [{ ["time-" + first]: "" }, { ["time-" + first]: "0" }, { ["watts-" + first]: "-1" }]) {
      assert.equal((await post(bikePath, { ...cardio, ...invalid }, a)).status, 400);
    }
    assert.equal((await post(bikePath, cardio, a)).status, 302);
    const bikeHistory = await fields(bikePath);
    assert.equal(bikeHistory.get("time-" + first), "12.5");
    assert.equal(bikeHistory.get("watts-" + first), "180");
    assert.equal(bikeHistory.get("time-" + second), "5");
    assert.equal(bikeHistory.get("watts-" + second), "");
    const powerUpdate = {...cardio, intent: "update", ["watts-" + first]: "185"};
    assert.equal((await post(bikePath, powerUpdate, a)).status, 302);
    assert.equal((await fields(bikePath)).get("watts-" + first), "185");
    const history = await (await get("/workouts/log", a)).text();
    assert.match(history, /185 W/);
    assert.match(history, /15 lb/);
    assert.match(history, /minutes/);
    assert.match(history, /Corrected session/);
    assert.doesNotMatch(await (await get("/workouts/log", b)).text(), /Corrected session/);
    assert.equal((await add(7, "rest", b)).status, 302);
    assert.equal((await plan({ intent: "generate", strength_days: "0", endurance_days: "0" }, b)).status, 302);
    assert.equal((await plan({ intent: "lock" }, b)).status, 302);
    const restWeek = await (await get("/workouts/log", b)).text();
    assert.match(restWeek, /Rest day/);
    assert.doesNotMatch(restWeek, />Log<\/a>/);
    const restOnlyLog = await (await get("/workouts/log/" + shift(6 - weekdayOffset), b)).text();
    assert.match(restOnlyLog, /Rest day/);
    assert.doesNotMatch(restOnlyLog, /name="quantity-/);
    // Tuesday was logged before its plan was locked, after the release backfill ran.
    const tuesday = shift(1 - weekdayOffset);
    const tuesdayPath = "/workouts/log/" + tuesday;
    await pool.query("UPDATE training_plan_days SET locked = false WHERE user_id = $1 AND planned_on = $2", [creator.id, tuesday]);
    for (const notes of ["Earlier Tuesday", "Saved Tuesday"]) {
      await pool.query(`INSERT INTO training_sessions (user_id, submission_id, workout_name, performed_on, notes, movements)
        VALUES ($1,$2,'Tuesday strength',$3,$4,$5)`, [creator.id, randomUUID(), tuesday, notes, JSON.stringify(sessions[0].movements)]);
    }
    await pool.query(migration);
    assert.equal((await plan({ intent: "lock" })).status, 302);
    assert.match(await (await get("/workouts/log", a)).text(), /Update log for Tuesday/);
    assert.doesNotMatch(await (await get("/workouts/log", b)).text(), /Update log for Tuesday/);
    const tuesdayPage = await (await get(tuesdayPath, a)).text();
    assert.match(tuesdayPage, /Saved Tuesday<\/textarea>/);
    assert.match(tuesdayPage, />Update log</);
    assert.equal((await post(tuesdayPath, { ...update, date: shift(9), notes: "Corrected Tuesday" }, a)).status, 302);
    assert.match(await (await get(tuesdayPath, a)).text(), /Corrected Tuesday<\/textarea>/);
    assert.match(await (await get("/workouts/log", a)).text(), /Update log for Tuesday/);
    assert.equal((await pool.query("SELECT id FROM training_sessions WHERE user_id = $1 AND workout_name = 'Tuesday strength'", [creator.id])).rowCount, 2);

    // Adopt the latest same-day legacy entry on upgrade without removing earlier history.
    for (const notes of ["Older Friday entry", "Latest Friday entry"]) {
      await pool.query(`INSERT INTO training_sessions (user_id, submission_id, workout_name, performed_on, notes, movements)
        VALUES ($1,$2,'Friday strength',$3,$4,$5)`, [creator.id, randomUUID(), pastFriday, notes, JSON.stringify(sessions[0].movements)]);
    }
    await pool.query(migration);
    await pool.query(migration);
    const oldPage = await (await get("/workouts/log/" + pastFriday, a)).text();
    assert.match(oldPage, /Latest Friday entry<\/textarea>/);
    assert.match(oldPage, />Update log</);
    assert.equal((await pool.query("SELECT id FROM training_sessions WHERE user_id = $1 AND performed_on = $2 AND workout_name = 'Friday strength'", [creator.id, pastFriday])).rowCount, 2);
    assert.equal((await post("/workouts", {}, a)).headers.get("Location"), "/workouts");
    assert.match((await get("/workouts/log", a)).headers.get("Location"), /sign-in/);
  } finally {
    await pool.end();
    await admin.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await admin.end();
  }
});
