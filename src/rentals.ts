import type { HostClient } from "@openchamber/sdk";

export type GpuModel = { name: string; gpus: number; dollarsPerHour: number };

export type Rentals = {
  /** GPUs in instances Vast.ai reports as running. */
  gpus: number;
  /** Running GPUs grouped by model, in first-seen order, with that model's combined $/h. */
  models: GpuModel[];
  /** Combined $/h of running instances. */
  dollarsPerHour: number;
  /** Instances that exist but are not running (still billed for storage). */
  stopped: number;
};

export class RentalsResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RentalsResponseError";
  }
}

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const PAGE_SIZE = 25;
const MAX_PAGES = 100;
const COLUMNS = JSON.stringify(["id", "actual_status", "num_gpus", "gpu_name", "dph_total"]);
// Vast rate-limits this endpoint per identity at a one-second minimum interval.
const NEXT_PAGE_DELAY_MS = 1_100;

function readPage(body: string) {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new RentalsResponseError("Vast.ai returned an unreadable instances response.");
  }
  const page = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const { instances, instances_found, total_instances, next_token } = page;
  if (page.success !== true || !Array.isArray(instances) || instances.length > PAGE_SIZE ||
      instances_found !== instances.length || typeof total_instances !== "number" ||
      !Number.isSafeInteger(total_instances) || total_instances < 0 ||
      (next_token !== null && (typeof next_token !== "string" || !next_token || instances.length === 0))) {
    throw new RentalsResponseError("Vast.ai returned an invalid instances page.");
  }
  return { instances: instances as unknown[], total: total_instances, next: next_token };
}

/** Read every page or fail without returning a partial burn rate. */
export async function fetchRentals(host: Pick<HostClient, "request">, current: () => boolean): Promise<Rentals> {
  const rows: unknown[] = [];
  const ids = new Set<number>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let expectedTotal: number | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    if (!current()) throw new RentalsResponseError("Rentals refresh cancelled.");
    const query: Record<string, string> = { limit: String(PAGE_SIZE), select_cols: COLUMNS };
    if (cursor !== null) {
      await new Promise<void>((resolve) => setTimeout(resolve, NEXT_PAGE_DELAY_MS));
      if (!current()) throw new RentalsResponseError("Rentals refresh cancelled.");
      query.after_token = cursor;
    }
    const result = await host.request({ method: "GET", path: "/api/v1/instances/", query });
    if (!current()) throw new RentalsResponseError("Rentals refresh cancelled.");
    if (result.status < 200 || result.status >= 300) throw new RentalsResponseError(`Vast.ai instances HTTP ${result.status}.`);
    const { instances, total, next } = readPage(result.body);
    expectedTotal ??= total;
    const count = rows.length + instances.length;
    if (total > MAX_PAGES * PAGE_SIZE || total !== expectedTotal || count > total || (next === null && count !== total)) {
      throw new RentalsResponseError("Vast.ai returned an incomplete instances list.");
    }
    for (const row of instances) {
      const id = row && typeof row === "object" ? (row as Record<string, unknown>).id : undefined;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || ids.has(id)) {
        throw new RentalsResponseError("Vast.ai returned an invalid or repeated instance ID.");
      }
      ids.add(id);
      rows.push(row);
    }
    if (next === null) return summarizeRentals(rows);
    if (cursors.has(next)) throw new RentalsResponseError("Vast.ai repeated an instances cursor.");
    cursors.add(next);
    cursor = next;
  }
  throw new RentalsResponseError("Vast.ai exceeded the instances page limit.");
}

export function summarizeRentals(instances: unknown[]): Rentals {
  const rentals: Rentals = { gpus: 0, models: [], dollarsPerHour: 0, stopped: 0 };
  for (const item of instances) {
    if (!item || typeof item !== "object") throw new RentalsResponseError("Vast.ai returned an invalid instance.");
    const instance = item as Record<string, unknown>;
    if (instance.actual_status !== null && typeof instance.actual_status !== "string") {
      throw new RentalsResponseError("Vast.ai returned an invalid instance status.");
    }
    if (instance.actual_status !== "running") {
      rentals.stopped++;
      continue;
    }
    const gpus = finite(instance.num_gpus);
    const price = finite(instance.dph_total);
    if (gpus === undefined || price === undefined) throw new RentalsResponseError("Vast.ai returned an incomplete running instance.");
    rentals.gpus += gpus;
    rentals.dollarsPerHour += price;
    const name = (typeof instance.gpu_name === "string" ? instance.gpu_name.trim() : "") || "GPU";
    const model = rentals.models.find((entry) => entry.name === name);
    if (model) {
      model.gpus += gpus;
      model.dollarsPerHour += price;
    } else {
      rentals.models.push({ name, gpus, dollarsPerHour: price });
    }
  }
  return rentals;
}

export function formatHoursLeft(credit: number, dollarsPerHour: number): string | undefined {
  if (!(dollarsPerHour > 0)) return undefined;
  // The epsilon keeps float sums such as 0.8 + 0.4 from flooring a whole hour away.
  const hours = Math.max(0, credit) / dollarsPerHour + 1e-9;
  if (hours < 1) return "<1 h";
  if (hours < 48) return `~${Math.floor(hours)} h`;
  return `~${Math.floor(hours / 24)} d`;
}

// Non-breaking spaces keep short phrases ("2 stopped", "~9 h") on one line in narrow frames.
const keep = (text: string) => text.replace(/ /g, "\u00a0");

/** What is rented: one line per running GPU model with its $/h, then stopped instances. */
export function gpuSummary(rentals: Rentals, money: (value: number) => string): string {
  const stopped = rentals.stopped > 0 ? keep(`${rentals.stopped} stopped`) : "";
  if (rentals.gpus === 0) return stopped ? `No GPUs running · ${stopped}` : "No rentals";
  const lines = rentals.models.map((model) => `${model.gpus} × ${model.name} · ${money(model.dollarsPerHour)}/h`);
  if (stopped) lines.push(stopped);
  return lines.join("\n");
}

/** Account-wide burn: total $/h of running instances and how long the credit lasts at that rate. */
export function spendSummary(
  rentals: Rentals,
  credit: number | undefined,
  money: (value: number) => string,
): string | undefined {
  if (!(rentals.dollarsPerHour > 0)) return undefined;
  const rate = `${money(rentals.dollarsPerHour)}/h total`;
  const left = credit === undefined ? undefined : formatHoursLeft(credit, rentals.dollarsPerHour);
  return left ? `${rate} · ${keep(left)} of credit` : rate;
}
