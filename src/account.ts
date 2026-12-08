export type AutoTopUp =
  | { kind: "on"; threshold?: number; amount?: number }
  | { kind: "off" }
  | { kind: "unknown" };

export type AccountCredit = {
  credit: number;
  userId?: number;
  billingFailed: boolean;
  threshold?: number;
  amount?: number;
};

export class AccountResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountResponseError";
  }
}

const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Vast.ai flags arrive as booleans or as 0/1; for example the primary payment method's
 * `verified` flag was observed as the integer `1`. Only those exact values count, so a
 * missing, string, null or other number stays unknown instead of being guessed.
 */
const flag = (value: unknown): boolean | undefined =>
  value === true || value === 1 ? true : value === false || value === 0 ? false : undefined;

/**
 * Vast.ai auto-top-up follows the console rule: it is on when the account has no failed
 * billing and the first payment method marked `is_primary` is `verified` (`true`/`1`).
 * A threshold or amount of 0 or null means Vast calculates it, so those keys are omitted
 * and the summary just says "on". Anything ambiguous stays unknown rather than guessed.
 */
export function parseAccountCredit(body: string): AccountCredit {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new AccountResponseError("Vast.ai returned an unreadable account response.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new AccountResponseError("Vast.ai returned an invalid account response.");
  }
  const account = payload as Record<string, unknown>;
  const credit = account.credit;
  if (typeof credit !== "number" || !Number.isFinite(credit)) {
    throw new AccountResponseError("Vast.ai did not return a valid credit amount.");
  }
  const result: AccountCredit = { credit, billingFailed: Boolean(account.billing_failed) };
  const id = account.id;
  if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) result.userId = id;
  if (positive(account.autobill_threshold)) result.threshold = account.autobill_threshold;
  if (positive(account.autobill_amount)) result.amount = account.autobill_amount;
  return result;
}

/**
 * Interprets the payment-methods response without keeping anything but the primary and
 * verified flags. Items are scanned in order: an unreadable item or `is_primary` before a
 * primary makes the result unknown, and the first item whose `is_primary` is true decides
 * from its `verified` flag. Later items are ignored. A valid list without a primary is off.
 */
export function autoTopUpFrom(account: AccountCredit, paymentMethodsBody: string | undefined): AutoTopUp {
  if (account.billingFailed) return { kind: "off" };
  if (paymentMethodsBody === undefined) return { kind: "unknown" };
  let payload: unknown;
  try {
    payload = JSON.parse(paymentMethodsBody);
  } catch {
    return { kind: "unknown" };
  }
  if (!Array.isArray(payload)) return { kind: "unknown" };
  for (const item of payload) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { kind: "unknown" };
    const isPrimary = flag((item as Record<string, unknown>).is_primary);
    if (isPrimary === undefined) return { kind: "unknown" };
    if (isPrimary === false) continue;
    const verified = flag((item as Record<string, unknown>).verified);
    if (verified === true) {
      const result: { kind: "on"; threshold?: number; amount?: number } = { kind: "on" };
      if (account.threshold !== undefined) result.threshold = account.threshold;
      if (account.amount !== undefined) result.amount = account.amount;
      return result;
    }
    return verified === false ? { kind: "off" } : { kind: "unknown" };
  }
  return { kind: "off" };
}

/** The payment-methods read only makes sense for a known user with no failed billing. */
export function paymentMethodsPath(account: AccountCredit): string | undefined {
  if (account.userId === undefined || account.billingFailed) return undefined;
  return `/api/v0/users/${account.userId}/payment-methods/`;
}

export function autoTopUpSummary(autoTopUp: AutoTopUp, money: (value: number) => string): string | undefined {
  if (autoTopUp.kind === "off") return "Auto-top-up off";
  if (autoTopUp.kind !== "on") return undefined;
  const { threshold, amount } = autoTopUp;
  if (threshold !== undefined && amount !== undefined) return `Auto-top-up +${money(amount)} below ${money(threshold)}`;
  if (threshold !== undefined) return `Auto-top-up on below ${money(threshold)}`;
  if (amount !== undefined) return `Auto-top-up +${money(amount)}`;
  return "Auto-top-up on";
}
