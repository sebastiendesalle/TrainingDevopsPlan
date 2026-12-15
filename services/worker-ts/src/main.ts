// The sync worker: every ~10 minutes it asks Garmin for your latest few
// activities (one small request, what the Connect app does when opened),
// then fetches laps and per-second data for runs that don't have them yet.
// Once a day it re-reads your whole history to pick up edits. It stays
// quiet at night and backs off when Garmin says to.

import { fetchRunDetails } from "./details";
import { getStatus, markError, markOk, saveActivities, setupDatabase } from "./db";
import { garmin, isAuthError, isRateLimit, keepTokens, onAuthError, onSuccess, WaitError } from "./garmin";

const CHECK_MS = 10 * 60_000;
const JITTER_MS = 2 * 60_000; // so the checks don't tick like a clock
const FULL_SYNC_MS = 24 * 3600_000;
const RATE_LIMIT_PAUSE_MS = 60 * 60_000;
const QUIET_FROM = 1; // local hours with no checks: 01:00–06:00
const QUIET_TO = 6;
const TIME_ZONE = "Europe/Brussels";

function localHour(): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: TIME_ZONE }).format(new Date())
  );
}

function jittered(ms: number): number {
  return ms + Math.round((Math.random() * 2 - 1) * JITTER_MS);
}

// One check. Returns how long to wait before the next one.
async function check(): Promise<number> {
  if (localHour() >= QUIET_FROM && localHour() < QUIET_TO) return 30 * 60_000;

  const { last_full } = await getStatus();
  const full = !last_full || Date.now() - new Date(last_full).getTime() > FULL_SYNC_MS;
  try {
    const GC = await garmin();
    const list = await GC.getActivities(0, full ? 1000 : 10);
    await saveActivities(list ?? []);
    const detailed = await fetchRunDetails(GC);
    await keepTokens();
    onSuccess();
    await markOk(full);
    if (full || detailed) {
      console.log(
        `WORKER: ${full ? `Full sync, ${list?.length ?? 0} activities` : "Checked"}` +
          (detailed ? `; details for ${detailed} runs.` : ".")
      );
    }
    return jittered(CHECK_MS);
  } catch (err: any) {
    const message = String(err?.message ?? err);
    await markError(message).catch(() => undefined);
    if (err instanceof WaitError) {
      console.warn(`WORKER: ${message}`);
    } else if (isRateLimit(err)) {
      console.warn("WORKER: Garmin asked to slow down; pausing for an hour.");
      return RATE_LIMIT_PAUSE_MS;
    } else if (isAuthError(err)) {
      console.warn(`WORKER: Garmin refused the request (${message}).`);
      await onAuthError();
    } else {
      console.error(`WORKER: Sync failed: ${message}`);
    }
    return jittered(CHECK_MS);
  }
}

async function loop() {
  let wait = CHECK_MS;
  try {
    wait = await check();
  } catch (err: any) {
    // The database itself failed; try again later.
    console.error("WORKER: Check failed:", err?.message ?? err);
  }
  setTimeout(loop, wait);
}

async function start() {
  console.log("--- WORKER STARTED ---");
  // The database may still be starting next to us; retry until it's up.
  for (;;) {
    try {
      await setupDatabase();
      break;
    } catch (err: any) {
      console.warn("WORKER: Database not ready yet:", err?.message ?? err);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
  loop();
}

start();
