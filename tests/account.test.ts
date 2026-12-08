import test from "node:test";
import assert from "node:assert/strict";
import {
  AccountResponseError,
  autoTopUpFrom,
  autoTopUpSummary,
  parseAccountCredit,
  paymentMethodsPath,
} from "../src/account.ts";

const money = (value: number) => `$${value}`;
const verified = '[{"is_primary":true,"verified":1}]';
const parse = (fields: object = {}) => parseAccountCredit(JSON.stringify({ credit: 1, ...fields }));
const topUp = (fields: object, methods: string | undefined) => autoTopUpFrom(parse(fields), methods);

test("uses numeric credit, not balance", () => {
  assert.equal(parseAccountCredit('{"credit":12.34,"balance":900}').credit, 12.34);
});

test("reported account gives on with no explicit values", () => {
  const account = parseAccountCredit(JSON.stringify({
    credit: 1,
    id: 7,
    has_billing: true,
    autobill_threshold: null,
    autobill_amount: null,
    billing_failed: false,
  }));
  assert.deepEqual(autoTopUpFrom(account, '[{"is_primary":true,"verified":1}]'), { kind: "on" });
  assert.equal(autoTopUpSummary({ kind: "on" }, money), "Auto-top-up on");
  assert.deepEqual(autoTopUpFrom(account, '[{"is_primary":true,"verified":true}]'), { kind: "on" });
  assert.deepEqual(autoTopUpFrom(account, '[{"is_primary":1,"verified":1}]'), { kind: "on" });
});

test("uses explicit threshold and amount when present", () => {
  assert.deepEqual(topUp({ autobill_threshold: 10, autobill_amount: 20 }, verified), { kind: "on", threshold: 10, amount: 20 });
  assert.equal(autoTopUpSummary({ kind: "on", threshold: 10, amount: 20 }, money), "Auto-top-up +$20 below $10");
  assert.equal(autoTopUpSummary(topUp({ autobill_threshold: 10 }, verified), money), "Auto-top-up on below $10");
  assert.equal(autoTopUpSummary(topUp({ autobill_amount: 20 }, verified), money), "Auto-top-up +$20");
});

test("omits zero, negative, string and non-finite thresholds and amounts", () => {
  for (const bad of [0, -5, "10"]) {
    assert.deepEqual(topUp({ autobill_threshold: bad }, verified), { kind: "on" });
    assert.deepEqual(topUp({ autobill_amount: bad }, verified), { kind: "on" });
  }
  for (const body of ['{"credit":1,"autobill_threshold":1e400}', '{"credit":1,"autobill_amount":-1e400}']) {
    assert.deepEqual(autoTopUpFrom(parseAccountCredit(body), verified), { kind: "on" });
  }
});

test("billing failure is off even with a verified primary or no payment methods", () => {
  assert.deepEqual(topUp({ billing_failed: true, id: 7 }, verified), { kind: "off" });
  assert.deepEqual(topUp({ billing_failed: true, id: 7 }, undefined), { kind: "off" });
});

test("a valid list without a verified primary is off", () => {
  assert.deepEqual(topUp({}, "[]"), { kind: "off" });
  assert.deepEqual(topUp({}, '[{"is_primary":true,"verified":false}]'), { kind: "off" });
  assert.deepEqual(topUp({}, '[{"is_primary":true,"verified":0}]'), { kind: "off" });
  assert.deepEqual(topUp({}, '[{"is_primary":false,"verified":1},{"is_primary":0,"verified":true}]'), { kind: "off" });
});

test("unreadable, non-array or ambiguous payment methods are unknown", () => {
  for (const methods of [undefined, "{", "null", "{}", '{"methods":[]}']) {
    assert.deepEqual(topUp({}, methods), { kind: "unknown" });
  }
  for (const methods of [
    '[{"is_primary":true}]',
    '[{"is_primary":true,"verified":"false"}]',
    '[{"is_primary":true,"verified":null}]',
    '[{"is_primary":true,"verified":2}]',
    '[{"is_primary":"true","verified":1}]',
    '[{"verified":1}]',
    "[null]",
    "[42]",
    '[{"is_primary":false},null]',
  ]) {
    assert.deepEqual(topUp({}, methods), { kind: "unknown" }, methods);
  }
});

test("has_billing false no longer forces off", () => {
  assert.deepEqual(topUp({ has_billing: false }, verified), { kind: "on" });
});

test("stops scanning at the first primary and ignores later items", () => {
  assert.deepEqual(topUp({}, '[{"is_primary":true,"verified":1},{"is_primary":"x"}]'), { kind: "on" });
  assert.deepEqual(topUp({}, '[{"is_primary":true,"verified":1},{}]'), { kind: "on" });
  assert.deepEqual(topUp({}, '[{"is_primary":"x"},{"is_primary":true,"verified":1}]'), { kind: "unknown" });
});

test("payment methods path only for a known user without failed billing", () => {
  assert.equal(paymentMethodsPath(parse({ id: 7 })), "/api/v0/users/7/payment-methods/");
  for (const id of [undefined, "7", 0, -1, 1.5]) {
    assert.equal(paymentMethodsPath(parse(id === undefined ? {} : { id })), undefined, String(id));
  }
  assert.equal(paymentMethodsPath(parse({ id: 7, billing_failed: true })), undefined);
});

test("auto-top-up text", () => {
  assert.equal(autoTopUpSummary({ kind: "on", threshold: 10, amount: 20 }, money), "Auto-top-up +$20 below $10");
  assert.equal(autoTopUpSummary({ kind: "on", threshold: 10 }, money), "Auto-top-up on below $10");
  assert.equal(autoTopUpSummary({ kind: "on", amount: 20 }, money), "Auto-top-up +$20");
  assert.equal(autoTopUpSummary({ kind: "on" }, money), "Auto-top-up on");
  assert.equal(autoTopUpSummary({ kind: "off" }, money), "Auto-top-up off");
  assert.equal(autoTopUpSummary({ kind: "unknown" }, money), undefined);
});

test("preserves real zero and accepts finite negative credit", () => {
  assert.equal(parseAccountCredit('{"credit":0,"balance":99}').credit, 0);
  assert.equal(parseAccountCredit('{"credit":-2.5}').credit, -2.5);
});

test("rejects missing, null, string, non-finite, malformed and invalid root values", () => {
  for (const body of ["{", "null", "[]", '"account"', "42", "{}", '{"credit":null}', '{"credit":"0"}', '{"credit":1e400}']) {
    assert.throws(() => parseAccountCredit(body), AccountResponseError, body);
  }
});
