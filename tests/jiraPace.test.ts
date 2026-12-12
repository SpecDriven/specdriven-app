// Automates specs/jira-integration/jira-plugin.feature.md "The plugin pauses
// between its calls to Jira" and the wait of "Jira says it is being asked
// too often" where no Jira is needed: the per-site queue of
// src/plugins/builtin/jira/server/pace.ts on a clock that only moves when a
// call sleeps or takes time, and how a wait Jira names is read and said.

import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  DEFAULT_JIRA_PAUSE_SECONDS,
  forgetJiraCalls,
  jiraClock,
  jiraPauseSeconds,
  paced,
  retryAfterSeconds,
  setJiraClock,
  setJiraPause,
  waitInWords,
} from "../src/plugins/builtin/jira/server/pace";

const A = "https://jira.acme.com";
const B = "https://jira.other.com";

let now: number;
let sleeps: number[];
/** A call that takes `ms` on the clock and answers when it was sent. */
const call = (ms = 0) => async () => {
  const sentAt = now;
  now += ms;
  return sentAt;
};

beforeEach(() => {
  now = 1_000_000;
  sleeps = [];
  setJiraClock({
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  });
  setJiraPause(null);
  forgetJiraCalls();
});

afterEach(() => {
  setJiraClock(null);
  setJiraPause(null);
  forgetJiraCalls();
});

test("each call to a site waits what is left of the pause since its last call ended", async () => {
  setJiraPause(async () => 2);
  // The first call to a site is sent at once; it takes 300 ms.
  expect(await paced(A, call(300))).toBe(1_000_000);
  expect(sleeps).toEqual([]);
  // The next waits the whole pause, counted from when the first ended.
  expect(await paced(A, call())).toBe(1_002_300);
  expect(sleeps).toEqual([2000]);
  // Half a second passes on its own: only the rest is waited.
  now += 500;
  await paced(A, call());
  expect(sleeps).toEqual([2000, 1500]);
  // Once the pause has passed on its own, nothing is waited.
  now += 5000;
  await paced(A, call());
  expect(sleeps).toEqual([2000, 1500]);
});

test("a site's first call, and calls to different sites, do not wait", async () => {
  await paced(A, call());
  await paced(B, call());
  expect(sleeps).toEqual([]);
  // Each site keeps its own count; two urls that differ only in case are one site.
  await paced(B.toUpperCase(), call());
  expect(sleeps).toEqual([DEFAULT_JIRA_PAUSE_SECONDS * 1000]);
});

test("a pause of 0 waits for nothing, and an unusable one is the default", async () => {
  setJiraPause(async () => 0);
  for (let i = 0; i < 4; i++) await paced(A, call());
  expect(sleeps).toEqual([]);
  expect([0, 0.5, 60].map(jiraPauseSeconds)).toEqual([0, 0.5, 60]);
  expect([undefined, null, "2", -1, 61, Number.NaN].map(jiraPauseSeconds)).toEqual(Array(6).fill(DEFAULT_JIRA_PAUSE_SECONDS));
  // A pause that cannot be read is the default too.
  setJiraPause(async () => {
    throw new Error("settings unreadable");
  });
  await paced(A, call());
  expect(sleeps).toEqual([1500]);
});

test("calls asked together go to a site one at a time, in the order asked, and a failed one does not stop the rest", async () => {
  const order: string[] = [];
  const named = (name: string, fail = false) => async () => {
    order.push(`${name}@${now - 1_000_000}`);
    now += 100;
    if (fail) throw new Error(`${name} failed`);
    return name;
  };
  const all = await Promise.allSettled([paced(A, named("one")), paced(A, named("two", true)), paced(A, named("three")), paced(B, named("other"))]);
  expect(all.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled", "fulfilled"]);
  // The other site's call is not held up; each of A's starts a pause after the one before ended.
  expect(order).toContain("one@0");
  expect(order.filter((o) => !o.startsWith("other")).map((o) => o.split("@")[0])).toEqual(["one", "two", "three"]);
  expect(sleeps.filter((ms) => ms === 1500).length).toBe(2);
});

test("the clock handed in is the one the calls wait by, and none is the wall clock", async () => {
  expect(jiraClock().now()).toBe(now);
  await jiraClock().sleep(40);
  expect(sleeps).toEqual([40]);
  setJiraClock(null);
  expect(Math.abs(jiraClock().now() - Date.now())).toBeLessThan(1000);
});

test("a wait Jira names is read from seconds or a date, and said in seconds or minutes", () => {
  expect(retryAfterSeconds("7", now)).toBe(7);
  expect(retryAfterSeconds(" 0 ", now)).toBe(0);
  expect(retryAfterSeconds("2.2", now)).toBe(3);
  expect(retryAfterSeconds(new Date(now + 30_000).toUTCString(), Math.floor(now / 1000) * 1000)).toBe(30);
  // A date already past is no wait; no header, or one that says neither, is unknown.
  expect(retryAfterSeconds(new Date(now - 60_000).toUTCString(), now)).toBe(0);
  expect([null, "", "soon", "-5"].map((h) => retryAfterSeconds(h, now))).toEqual([null, null, null, null]);

  expect([null, 0, 1, 2, 30, 90, 91, 600, 3601].map(waitInWords)).toEqual([
    "a minute",
    "a second",
    "a second",
    "2 seconds",
    "30 seconds",
    "90 seconds",
    "2 minutes",
    "10 minutes",
    "61 minutes",
  ]);
});
