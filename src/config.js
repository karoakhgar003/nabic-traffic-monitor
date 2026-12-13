/**
 * Settings come from .env next to package.json, or the file NABIC_ENV_FILE
 * names (the server install uses /etc/nabic-monitor.env). Variables already in
 * the environment win. Node reads the file itself — no dotenv dependency.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const envFile = process.env.NABIC_ENV_FILE || path.join(ROOT, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
else if (process.env.NABIC_ENV_FILE) throw new Error(`NABIC_ENV_FILE not found: ${envFile}`);

const env = (name, fallback = "") => (process.env[name] ?? fallback).trim();
const num = (name, fallback) => {
  const raw = env(name);
  if (raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
};
const list = (name) =>
  env(name)
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

export function loadConfig() {
  const cfg = {
    nabic: {
      baseUrl: env("NABIC_URL", "http://monitoring.nabic.net").replace(/\/+$/, ""),
      username: env("NABIC_USERNAME"),
      password: env("NABIC_PASSWORD"),
    },
    thresholdGb: num("THRESHOLD_GB", 300),
    checkEveryMinutes: num("CHECK_INTERVAL_MINUTES", 30),
    remindEveryHours: num("REMIND_EVERY_HOURS", 24),
    failuresBeforeEmail: num("FAILURES_BEFORE_EMAIL", 3),
    stateFile: path.resolve(ROOT, env("STATE_FILE", "data/state.json")),

    sms: {
      apiKey: env("IPPANEL_API_KEY"),
      fromNumber: env("IPPANEL_FROM_NUMBER"),
      patternCode: env("IPPANEL_PATTERN_CODE"),
      // Defaults fit the pattern "ترافیک سرور %server% در حال اتمام است، شارژش کن":
      // a server placeholder and no remaining-traffic one.
      patternRemainingParam: env("IPPANEL_PATTERN_PARAM", ""),
      patternServerParam: env("IPPANEL_PATTERN_SERVER_PARAM", "server"),
      recipients: list("ALERT_SMS_TO"),
    },

    email: {
      host: env("SMTP_HOST"),
      port: num("SMTP_PORT", 465),
      secure: env("SMTP_SECURE", "") === "" ? num("SMTP_PORT", 465) === 465 : env("SMTP_SECURE") === "true",
      user: env("SMTP_USER"),
      pass: env("SMTP_PASS"),
      from: env("EMAIL_FROM"),
      to: list("ALERT_EMAIL_TO").join(", "),
    },
  };

  if (!cfg.nabic.username || !cfg.nabic.password) {
    throw new Error("Set NABIC_USERNAME and NABIC_PASSWORD in .env");
  }
  return cfg;
}

/** Which channels have enough settings to be used. */
export function enabledChannels(cfg) {
  return {
    // The sender line is optional: IpPanelSms looks it up from the key.
    sms: Boolean(cfg.sms.apiKey && cfg.sms.recipients.length),
    email: Boolean(cfg.email.host && cfg.email.to),
  };
}
