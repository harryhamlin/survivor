import { Link, redirect, replace } from "react-router";
import type { Route } from "./+types/training-index";
import { landingWorkoutDates, requireTrainingUser } from "../training/data.server";
import { localToday, trainingPath } from "../training/model";

const logPath = trainingPath + "/log";

export async function loader({ request }: Route.LoaderArgs) {
  const dates = await landingWorkoutDates(await requireTrainingUser(request));
  if (!dates.length) throw redirect(logPath);
  return dates;
}

export async function clientLoader({ serverLoader }: Route.ClientLoaderArgs) {
  const dates = await serverLoader();
  const today = localToday();
  throw replace(dates.includes(today) ? logPath + "/" + today : logPath);
}
clientLoader.hydrate = true as const;

export function HydrateFallback() {
  return <Link className="tr-text-link" to={logPath}>Open training log</Link>;
}
export default HydrateFallback;
