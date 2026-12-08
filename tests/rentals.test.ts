import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { GuestRequest } from "@openchamber/sdk";
import { fetchRentals, formatHoursLeft, gpuSummary, summarizeRentals, spendSummary as spend, RentalsResponseError } from "../src/rentals.ts";

const money = (value: number) => `$${value.toFixed(2)}`;
// Compare with ordinary spaces; summaries use non-breaking ones inside short phrases.
const plain = (text: string | undefined) => text?.replace(/ /g, " ");
const gpus = (rentals: Parameters<typeof gpuSummary>[0]) => plain(gpuSummary(rentals, money));
const spendSummary = (...args: Parameters<typeof spend>) => plain(spend(...args));
const body = (instances: unknown[], next_token: string | null = null, total_instances = instances.length) =>
  JSON.stringify({ success: true, instances_found: instances.length, instances, total_instances, next_token });
const ok = (body: string) => ({ status: 200, body });
const running = (num_gpus: number, gpu_name: string, dph_total: number) => ({ actual_status: "running", num_gpus, gpu_name, dph_total });
const active = (id: number) => ({ id, ...running(1, "Mock GPU", 0.5) });
const current = () => true;

test("running instances add GPUs and $/h; stopped instances are only counted", () => {
  const rentals = summarizeRentals([
    running(2, "RTX 5090", 0.8),
    running(1, "RTX 5090", 0.4),
    { actual_status: "exited", num_gpus: 4, gpu_name: "H100", dph_total: 9 },
    { actual_status: "loading", num_gpus: 1, gpu_name: "A100", dph_total: 1 },
    { actual_status: null },
  ]);
  assert.equal(rentals.gpus, 3);
  assert.equal(rentals.models.length, 1);
  assert.ok(Math.abs(rentals.dollarsPerHour - 1.2) < 1e-9);
  assert.equal(rentals.stopped, 3);
  assert.equal(gpus(rentals), "3 × RTX 5090 · $1.20/h\n3 stopped");
  assert.equal(spendSummary(rentals, 12, money), "$1.20/h total · ~10 h of credit");
});

test("mixed GPU models are listed; rate without a known credit has no time left", () => {
  const rentals = summarizeRentals([running(1, "RTX 5090", 0.5), running(1, "RTX 3060", 0.1)]);
  assert.equal(gpus(rentals), "1 × RTX 5090 · $0.50/h\n1 × RTX 3060 · $0.10/h");
  assert.equal(spendSummary(rentals, undefined, money), "$0.60/h total");
});

test("empty page and only stopped instances have no spend line", async () => {
  const none = await fetchRentals({ request: async () => ok(body([])) }, current);
  assert.equal(gpus(none), "No rentals");
  assert.equal(spendSummary(none, 10, money), undefined);
  const stopped = summarizeRentals([{ actual_status: "exited" }]);
  assert.equal(gpus(stopped), "No GPUs running · 1 stopped");
  assert.equal(spendSummary(stopped, 10, money), undefined);
});

test("replay a synthetic one-row terminal page matching the direct-read shape", async () => {
  const rentals = await fetchRentals({ request: async () => ok(body([active(1)])) }, current);
  assert.equal(gpus(rentals), "1 × Mock GPU · $0.50/h");
});

test("fixed same-origin GET follows opaque cursors and combines all pages within the rate limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const cursor = "fictional+/=&next_token=%test";
  const requests: GuestRequest[] = [];
  const result = fetchRentals({ request: async (req) => {
    requests.push(req);
    if (requests.length === 1) return ok(body([active(1), ...Array.from({ length: 24 }, (_, i) => ({ id: i + 2, actual_status: null }))], cursor, 26));
    assert.equal(requests.length, 2);
    if (Date.now() < 1000) return { status: 429, body: "" };
    return ok(body([active(26)], null, 26));
  } }, current);
  assert.equal(requests.length, 1, "first page is immediate");
  await Promise.resolve();
  t.mock.timers.tick(999);
  assert.equal(requests.length, 1, "no continuation within the minimum interval");
  t.mock.timers.tick(101);
  const rentals = await result;
  assert.equal(requests.length, 2);
  for (const { method, path, query } of requests) {
    assert.equal(method, "GET");
    assert.equal(path, "/api/v1/instances/");
    assert.equal(query?.limit, "25");
    assert.deepEqual(JSON.parse(query!.select_cols), ["id", "actual_status", "num_gpus", "gpu_name", "dph_total"]);
  }
  assert.equal(requests[0].query?.after_token, undefined);
  assert.equal(new URLSearchParams(new URLSearchParams(requests[1].query).toString()).get("after_token"), cursor);
  assert.equal(gpus(rentals), "2 × Mock GPU · $1.00/h\n24 stopped");
});

test("malformed pages throw instead of looking like zero rentals", async () => {
  for (const bad of ["not json", "{}", '{"instances":null}', body([null]), body([{ id: 1 }]),
    body([{ id: 1, actual_status: "running", num_gpus: 1 }]), body([active(1)], null, 2),
    body([], "cursor", 1), body([], null, 2501), JSON.stringify({ ...JSON.parse(body([])), instances_found: 1 }),
    JSON.stringify({ ...JSON.parse(body([])), next_token: undefined }), JSON.stringify({ ...JSON.parse(body([])), success: false })]) {
    await assert.rejects(fetchRentals({ request: async () => ok(bad) }, current), RentalsResponseError, bad);
  }
});

test("next-page errors, cycles, duplicate IDs and changing totals reject a partial read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const second of [
    async () => ({ status: 503, body: "" }),
    async () => { throw new Error("transport error"); },
    async () => ok(body([active(2)], "cursor", 3)),
    async () => ok(body([active(1), active(3)], null, 3)),
    async () => ok(body([active(2)], null, 2)),
  ]) {
    let calls = 0;
    const rejected = assert.rejects(fetchRentals({ request: async () => {
      if (++calls === 1) return ok(body([active(1)], "cursor", 3));
      assert.equal(calls, 2);
      return second();
    } }, current));
    await Promise.resolve();
    t.mock.timers.tick(1100);
    await rejected;
    assert.equal(calls, 2);
  }
});

test("advancing cursors still stop after the bounded page limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const rejected = assert.rejects(fetchRentals({ request: async () => {
    ++calls;
    return ok(body([active(calls)], `cursor${calls}`, 2500));
  } }, current), /page limit/);
  for (let i = 1; i < 100; i++) {
    await setImmediate();
    t.mock.timers.tick(1100);
  }
  await rejected;
  assert.equal(calls, 100);
});

test("generation cancellation after an in-flight page prevents further requests", async () => {
  let isCurrent = true;
  let calls = 0;
  const pending = Promise.withResolvers<ReturnType<typeof ok>>();
  const result = fetchRentals({ request: () => {
    calls++;
    return pending.promise;
  } }, () => isCurrent);
  isCurrent = false;
  pending.resolve(ok(body([active(1)], "cursor", 2)));
  await assert.rejects(result, /cancelled/);
  assert.equal(calls, 1);
});

test("generation cancellation during the continuation delay prevents another GET", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let isCurrent = true;
  let calls = 0;
  const rejected = assert.rejects(fetchRentals({ request: async () => {
    calls++;
    return ok(body([active(1)], "cursor", 2));
  } }, () => isCurrent), /cancelled/);
  await Promise.resolve();
  assert.equal(calls, 1);
  isCurrent = false;
  t.mock.timers.tick(1100);
  await rejected;
  assert.equal(calls, 1);
});

test("time left at the current rate", () => {
  assert.equal(formatHoursLeft(10, 0), undefined);
  assert.equal(formatHoursLeft(0.1, 1), "<1 h");
  assert.equal(formatHoursLeft(-5, 1), "<1 h");
  assert.equal(formatHoursLeft(10.01, 0.12), "~3 d");
  assert.equal(formatHoursLeft(5, 0.12), "~41 h");
});
