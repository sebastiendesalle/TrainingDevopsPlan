// One Garmin session that lives as long as the worker, the way the Connect
// app on a phone does: the saved tokens are loaded once, Garmin swaps the
// short-lived one when it expires (about once a day), and the new one is
// saved. A username/password login, the thing Garmin flags as a bot, only
// happens when there are no tokens at all, and at most once every 6 hours.

import { GarminConnect } from "garmin-connect";
import { clearTokens, getSavedTokens, getStatus, markLoginAttempt, saveTokens } from "./db";

const LOGIN_GAP_MS = 6 * 3600_000;

let gc: GarminConnect | null = null;
let savedOauth2 = ""; // what the database holds, to spot a refresh
let authFailures = 0;

export class WaitError extends Error {}

export async function garmin(): Promise<GarminConnect> {
  if (gc) return gc;
  const username = process.env.GARMIN_USER;
  const password = process.env.GARMIN_PASS;
  if (!username || !password) throw new WaitError("Garmin username or password not set");

  const client = new GarminConnect({ username, password });
  const tokens = await getSavedTokens();
  if (tokens) {
    client.client.oauth1Token = tokens.oauth1;
    client.client.oauth2Token = tokens.oauth2;
    savedOauth2 = JSON.stringify(tokens.oauth2);
    console.log("WORKER: Loaded saved Garmin tokens.");
  } else {
    const { last_login_attempt } = await getStatus();
    if (last_login_attempt && Date.now() - new Date(last_login_attempt).getTime() < LOGIN_GAP_MS) {
      throw new WaitError("no Garmin tokens; waiting before the next login attempt");
    }
    await markLoginAttempt();
    console.log("WORKER: No tokens, logging in to Garmin...");
    await client.login(username, password);
    console.log("WORKER: Garmin login successful.");
  }
  gc = client;
  await keepTokens();
  return client;
}

// Save the tokens whenever Garmin has handed out a new short-lived one.
export async function keepTokens(): Promise<void> {
  if (!gc) return;
  const now = JSON.stringify(gc.client.oauth2Token ?? null);
  if (now === savedOauth2) return;
  await saveTokens({ oauth1: gc.client.oauth1Token, oauth2: gc.client.oauth2Token });
  savedOauth2 = now;
}

export function isAuthError(err: any): boolean {
  const status = err?.response?.status;
  return status === 401 || status === 403 || /\b(401|403)\b/.test(String(err?.message ?? err));
}

export function isRateLimit(err: any): boolean {
  return err?.response?.status === 429 || /\b429\b/.test(String(err?.message ?? err));
}

// A refused request: first just start a fresh session from the saved
// tokens; only if that's refused too are the tokens dropped, so the next
// login (rate-limited above) can replace them.
export async function onAuthError(): Promise<void> {
  gc = null;
  authFailures++;
  if (authFailures >= 2) {
    console.warn("WORKER: Garmin keeps refusing the saved tokens; clearing them.");
    await clearTokens();
    savedOauth2 = "";
    authFailures = 0;
  }
}

export function onSuccess(): void {
  authFailures = 0;
}
