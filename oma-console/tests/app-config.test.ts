import assert from "node:assert/strict";
import test from "node:test";

import { configValues } from "../components/app-config";
import { appConfig } from "../lib/apps";

const config = appConfig.parse({
  deployment_id: "0f9b7c33-9f2d-4c43-9a51-0e7a7c1e2b11",
  last_config: null,
  fields: [
    { name: "SMTP_HOST", label: "SMTP host", type: "text", required: true, set: true, value: "smtp.example.com" },
    { name: "SMTP_PORT", label: "SMTP port", type: "number", required: true, default: "587", set: false },
    { name: "SMTP_PASSWORD", label: "SMTP password", type: "password", required: false, set: true, value: "leaked" },
  ],
});

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

test("a password value from the host is dropped before it reaches the browser", () => {
  assert.equal(config.fields[2].value, undefined);
});

test("a blank password keeps the saved one; remove clears it", () => {
  assert.deepEqual(configValues(config.fields, form({ SMTP_HOST: "smtp.example.com", SMTP_PORT: "" })),
    { values: { SMTP_HOST: "smtp.example.com", SMTP_PORT: null } });
  assert.deepEqual(configValues(config.fields, form({ SMTP_HOST: "h", SMTP_PASSWORD: "new" })),
    { values: { SMTP_HOST: "h", SMTP_PORT: null, SMTP_PASSWORD: "new" } });
  assert.deepEqual(configValues(config.fields, form({ SMTP_HOST: "h", SMTP_PASSWORD__clear: "on" })),
    { values: { SMTP_HOST: "h", SMTP_PORT: null, SMTP_PASSWORD: null } });
});

test("required and typed fields are checked before sending", () => {
  assert.deepEqual(configValues(config.fields, form({ SMTP_HOST: "" })), { error: "SMTP host is required." });
  assert.deepEqual(configValues(config.fields, form({ SMTP_HOST: "h", SMTP_PORT: "25a" })), { error: "SMTP port must be a whole number." });
});

test("an impossible port and encryption pair is caught before sending", () => {
  const smtp = appConfig.parse({ deployment_id: "d", last_config: null, fields: [
    { name: "SMTP_PORT", label: "SMTP port", type: "number", required: true, default: "587", set: false },
    { name: "SMTP_TLS", label: "Encryption", type: "select", options: ["STARTTLS", "TLS", "none"], required: false, default: "STARTTLS", set: false },
  ] }).fields;
  assert.match(String((configValues(smtp, form({ SMTP_PORT: "465", SMTP_TLS: "STARTTLS" })) as { error: string }).error), /465 needs Encryption set to TLS/);
  assert.deepEqual(configValues(smtp, form({ SMTP_PORT: "465", SMTP_TLS: "TLS" })), { values: { SMTP_PORT: "465", SMTP_TLS: "TLS" } });
  assert.match(String((configValues(smtp, form({ SMTP_PORT: "587", SMTP_TLS: "TLS" })) as { error: string }).error), /587 needs Encryption set to STARTTLS/);
});
