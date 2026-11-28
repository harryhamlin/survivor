import { useEffect, useRef, useState } from "react";
import { data, Form, Link, redirect, useFetcher, useNavigation } from "react-router";
import type { Route } from "./+types/training-weekly-plan";
import { readFormData } from "../security.server";
import { editWeeklyPlan, listExercises, listPlanDays, planWindow, requireTrainingUser } from "../training/data.server";
import { modalities, type Modality } from "../training/generator";
import { addDays, formatDate, movementFocuses, restChoice, trainingPath, weekdays, weekStart, type Exercise } from "../training/model";
import { ExerciseOptions, FormMessage, PageTitle, useLocalToday } from "../training/ui";

export const meta = () => [{ title: "Weekly plan | Torchsnuffers Training" }];

export async function loader({ request }: Route.LoaderArgs) {
  const user = await requireTrainingUser(request);
  const { today, from, to, selectedWeek } = planWindow(request);
  const [exercises, days] = await Promise.all([listExercises(user), listPlanDays(user, from, to)]);
  return { exercises, days, today, selectedWeek };
}

export async function action({ request }: Route.ActionArgs) {
  const user = await requireTrainingUser(request);
  const form = await readFormData(request);
  const intent = form.get("intent");
  const error = await editWeeklyPlan(user, form);
  if (error) return data({ error }, { status: 400 });
  if (form.get("dialog") === "exercise") return data({ error: null });
  return redirect(trainingPath + (intent === "lock" ? "/log" : "/weekly-plan") + "?week=" + form.get("week"));
}

const dayCounts = Array.from({ length: 8 }, (_, n) => n);

function Generator({ exercises, days, week, busy }: {
  exercises: Exercise[]; days: Route.ComponentProps["loaderData"]["days"]; week: string; busy: boolean;
}) {
  const [strength, setStrength] = useState(() => days.length ? days.filter(d => d.kind === "Strength").length : 3);
  const [endurance, setEndurance] = useState(() => days.length ? days.filter(d => d.kind === "Endurance").length : 2);
  const [modality, setModality] = useState<Modality>(days[0]?.modality ?? "full-body");
  const rotation = modalities[modality].rotation;
  const trainingDays = strength + endurance;
  const assignedRest = days.filter(d => d.rest_assigned).length;
  const countError = trainingDays > 7 ? "Strength and endurance days can't add up to more than 7."
    : trainingDays + assignedRest > 7 ? `You assigned Rest to ${assignedRest} of the 7 days. Lower the training day counts or remove a Rest assignment.`
    : null;
  return <Form method="post" className="tr-form mb-8 border border-primary/40 p-4">
    <h2>Generate this week</h2>
    <input type="hidden" name="week" value={week}/>
    <label>Workout modality<select name="modality" value={modality} onChange={e => setModality(e.target.value as Modality)}>
      {Object.entries(modalities).map(([value, option]) => <option key={value} value={value}>{option.label}</option>)}
    </select></label>
    <p className="tr-muted" aria-live="polite">{rotation.length > 1
      ? `Strength days cycle through ${rotation.map(d => d.label.toLowerCase()).join(" → ")}.` +
        (strength < rotation.length ? ` Choose at least ${rotation.length} strength days to include the full split this week.` : "")
      : modality === "full-body-lower" ? "Each strength day starts with two leg and two glute exercises, then a push and a pull, as your library allows."
      : `Each strength day draws from ${rotation[0].slots.map(s => s.label.toLowerCase()).join(" → ")}.`}</p>
    <input type="hidden" name="intent" value="generate"/>
    <div className="tr-pair">
      <label>Strength days<select name="strength_days" value={strength} onChange={e => setStrength(Number(e.target.value))}>
        {dayCounts.map(n => <option key={n}>{n}</option>)}</select></label>
      <label>Endurance days<select name="endurance_days" value={endurance} onChange={e => setEndurance(Number(e.target.value))}>
        {dayCounts.map(n => <option key={n}>{n}</option>)}</select></label>
    </div>
    <p className={countError ? "tr-error" : "tr-muted"} aria-live="polite">
      {countError ?? `Rest days: ${7 - trainingDays}`}
    </p>
    <details className="tr-fieldset">
      <summary className="cursor-pointer">Choose exercises to include</summary>
      <p className="tr-muted">Choose any exercises you want this week. The planner fills open slots from your library using the selected modality.</p>
      {movementFocuses.map(focus => {
        const options = exercises.filter(e => e.focus === focus);
        return options.length ? <div key={focus}>
          <h3 className="mb-1 mt-3 font-semibold">{focus}</h3>
          <div className="tr-choices tr-exercise-picks">{options.map(e => <label key={e.id}>
            <input type="checkbox" name="pick" value={e.id}/>{e.name}
          </label>)}</div>
        </div> : null;
      })}
    </details>
    <button className="tr-button" type="submit" disabled={busy || countError !== null}>Generate week</button>
  </Form>;
}

// Trades a whole weekday with another. The picker stays hidden until you ask to swap.
function DaySwap({ day, week, busy }: { day: number; week: string; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const name = weekdays[day - 1];
  if (!open) return <button type="button" className="tr-text-link" onClick={() => setOpen(true)}
    aria-label={"Swap " + name + " with another day"}>Swap days</button>;
  return <Form method="post" className="flex items-center gap-2 text-sm" onSubmit={() => setOpen(false)}>
    <input type="hidden" name="intent" value="swap-days"/>
    <input type="hidden" name="week" value={week}/>
    <input type="hidden" name="day" value={day}/>
    <select name="with" aria-label={"Swap " + name + " with"} required defaultValue="" autoFocus
      className="border border-primary/40 bg-background px-2 py-1 text-primary">
      <option value="" disabled>Swap with…</option>
      {weekdays.map((other, i) => i + 1 !== day && <option key={other} value={i + 1}>{other}</option>)}
    </select>
    <button type="submit" className="tr-text-link" disabled={busy}>Swap</button>
    <button type="button" className="tr-text-link" onClick={() => setOpen(false)}>Cancel</button>
  </Form>;
}

type ExerciseEntry = Pick<Exercise, "id" | "name">;

function ExerciseDialog({ entry, day, week, options, onClose }: {
  entry?: ExerciseEntry; day: number; week: string; options: Exercise[]; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const fetcher = useFetcher<typeof action>();
  const [selection, setSelection] = useState("");
  const name = weekdays[day - 1];
  const busy = fetcher.state !== "idle";
  const editingRest = entry?.id === restChoice;

  useEffect(() => {
    if (dialog.current?.open) return;
    opener.current = document.activeElement;
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (!busy && fetcher.data?.error === null) dialog.current?.close();
  }, [busy, fetcher.data]);

  function save(intent: "add" | "switch" | "remove", exercise: string) {
    fetcher.submit({ dialog: "exercise", intent, week, day: String(day), exercise, replacement: selection },
      { method: "post", preventScrollReset: true });
  }

  return <dialog ref={dialog} aria-labelledby="exercise-dialog-title"
    className="m-auto w-[calc(100%-2rem)] max-w-sm border border-primary/40 bg-background p-5 text-primary backdrop:bg-black/70"
    onCancel={e => { if (busy) e.preventDefault(); }}
    onClose={() => {
      if (!opener.current?.isConnected) document.getElementById("add-exercise-" + day)?.focus({ preventScroll: true });
      onClose();
    }}>
    <form className="tr-form" onSubmit={e => {
      e.preventDefault();
      if (entry && !editingRest) save("switch", entry.id);
      else save("add", selection);
    }}>
      <h2 id="exercise-dialog-title" className="break-words">{entry ? entry.name + " · " + name : "Add an exercise to " + name}</h2>
      <label>{entry ? "Switch to" : "Exercise"}
        <select autoFocus required value={selection} onChange={e => setSelection(e.target.value)}>
          <option value="" disabled>Choose exercise</option>
          {!editingRest && <option value={restChoice}>Rest</option>}
          <ExerciseOptions exercises={options}/>
        </select>
      </label>
      {selection === restChoice && <p className="tr-muted">Rest replaces the exercises planned for this date.</p>}
      <FormMessage error={fetcher.data?.error ?? undefined}/>
      <button type="submit" className="tr-button" disabled={busy || !selection}>
        {selection === restChoice ? "Set rest day" : entry ? "Switch" : "Add"}
      </button>
      <div className="flex items-center gap-4">
        {entry && <button type="button" className="tr-text-link" disabled={busy} onClick={() => save("remove", entry.id)}>Remove</button>}
        <button type="button" className="tr-text-link ml-auto" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
      </div>
    </form>
  </dialog>;
}

export default function WeeklyPlan({ loaderData: { exercises, days: loaded, today, selectedWeek }, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  const currentWeek = weekStart(useLocalToday(today));
  const week = selectedWeek ?? currentWeek;
  const end = addDays(week, 6);
  const days = loaded.filter(d => d.date >= week && d.date <= end);
  const [editor, setEditor] = useState<{ date: string; entry?: ExerciseEntry } | null>(null);
  const locked = days.some(d => d.locked);
  return <>
    <PageTitle title="Weekly plan"/>
    <nav aria-label="Choose week" className="mb-2 flex flex-wrap gap-2">
      <Link className="tr-secondary" to={trainingPath + "/weekly-plan?week=" + addDays(week, -7)}>Previous week</Link>
      <Link className="tr-secondary" to={trainingPath + "/weekly-plan"} aria-current={week === currentWeek ? "page" : undefined}>Current week</Link>
      <Link className="tr-secondary" to={trainingPath + "/weekly-plan?week=" + addDays(week, 7)}>Next week</Link>
    </nav>
    <p className="tr-intro">{formatDate(week)}–{formatDate(end)}</p>
    <FormMessage error={actionData?.error ?? undefined}/>
    {exercises.length ? <Generator key={week} exercises={exercises} days={days} week={week} busy={busy}/>
      : <p className="mb-6"><Link className="tr-text-link" to={trainingPath + "/exercises/new?next=weekly-plan&week=" + week}>Add your first exercise</Link></p>}
    <div className="tr-list">{weekdays.map((day, index) => {
      const dayNumber = index + 1;
      const date = addDays(week, index);
      const plan = days.find(d => d.date === date);
      const planned = plan?.exercises ?? [];
      const entries = plan?.rest_assigned ? [{ id: restChoice, name: "Rest" }] : planned;
      return <section key={date} className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{day} · {formatDate(date)}{plan && <span className="tr-muted font-normal"> · {plan.strength_focus ?? plan.kind}</span>}</h2>
          <DaySwap week={week} day={dayNumber} busy={busy}/>
        </div>
        {entries.length ? <ul className="mt-2 space-y-2">{entries.map(entry => <li key={entry.id}>
          <button type="button" className="cursor-pointer text-left break-words underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
            aria-haspopup="dialog" onClick={() => setEditor({ date, entry })}>{entry.name}</button>
        </li>)}</ul> : <p className="tr-muted">{plan?.kind === "Rest" ? "Rest day" : "No exercises planned"}</p>}
        <button type="button" id={"add-exercise-" + dayNumber} className="tr-text-link mt-2 block" aria-haspopup="dialog"
          onClick={() => setEditor({ date })} aria-label={"Add an exercise to " + day}>Add exercise</button>
        {editor?.date === date && <ExerciseDialog entry={editor.entry} day={dayNumber} week={week} onClose={() => setEditor(null)}
          options={exercises.filter(e => !planned.some(p => p.id === e.id && (editor.entry || p.assigned)))}/>}
      </section>;
    })}</div>
    {locked ? <Link className="tr-button mt-8" to={trainingPath + "/log?week=" + week}>Open this week in the training log</Link>
      : <Form method="post" className="tr-form mt-8">
        <input type="hidden" name="intent" value="lock"/>
        <input type="hidden" name="week" value={week}/>
        <button className="tr-button" disabled={busy || !days.some(d => d.rest_assigned || d.exercises.length)}>Lock in this week</button>
      </Form>}
  </>;
}
