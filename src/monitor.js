#!/usr/bin/env node
/**
 * Nabic traffic monitor.
 *
 *   node src/monitor.js              run forever, checking every CHECK_INTERVAL_MINUTES
 *                                    (with PORT set, also answers health checks on it)
 *   node src/monitor.js --once       one check, alert if needed, exit (for cron)
 *   node src/monitor.js --check      log in and print remaining traffic; sends nothing
 *   node src/monitor.js --dump       save the dashboard HTML to data/ (to adapt the parser)
 *   node src/monitor.js --test-sms   send a test SMS
 *   node src/monitor.js --test-email send a test email
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { loadConfig, enabledChannels, ROOT } from "./config.js";
import { NabicClient } from "./nabic.js";
import { readTraffic, formatGb } from "./parse.js";
import { IpPanelSms } from "./sms.js";
import { SmtpEmail } from "./email.js";
import { loadState, saveState } from "./state.js";

const HOUR = 3_600_000;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function makeNotifiers(cfg) {
  const on = enabledChannels(cfg);
  return {
    sms: on.sms ? new IpPanelSms(cfg.sms) : null,
    email: on.email ? new SmtpEmail(cfg.email) : null,
  };
}

/** "line +983000…", saying whether it was found on the account or set by hand. */
async function smsLineNote(sms) {
  try {
    const { line, all } = await sms.senderLine();
    if (!all) return `line ${line} (IPPANEL_FROM_NUMBER)`;
    const others = all.slice(1);
    return (
      `line ${line} (found on your IPPanel account` +
      (others.length ? `; other lines: ${others.join(", ")}. Set IPPANEL_FROM_NUMBER to use one of them` : "") +
      ")"
    );
  } catch (e) {
    return `line lookup FAILED: ${e.message}`;
  }
}

/** Text for one low-traffic alert. */
function lowTrafficMessages(server, cfg) {
  const remaining = formatGb(server.remainingGb);
  // Plain-text SMS (no pattern yet): same wording as the pattern, plus the GB left.
  const sms =
    `ترافیک سرور ${server.name} در حال اتمام است، شارژش کن\n` +
    `باقیمانده: ${remaining} گیگابایت`;
  const subject = `⚠️ Low VPS traffic: ${server.name} has ${remaining} GB left`;
  const details = [
    `Server: ${server.name}`,
    `Remaining: ${remaining} GB`,
    server.totalGb != null ? `Total: ${formatGb(server.totalGb)} GB` : null,
    server.usedGb != null ? `Used: ${formatGb(server.usedGb)} GB` : null,
    server.packageStatus ? `Package: ${server.packageStatus}` : null,
    server.powerOn != null ? `Power: ${server.powerOn ? "on" : "off"}` : null,
    `Threshold: ${cfg.thresholdGb} GB`,
    "",
    `Recharge it before it runs out. Panel: ${cfg.nabic.baseUrl}`,
  ].filter((l) => l !== null);
  return {
    sms,
    email: { subject, text: details.join("\n") },
  };
}

async function notify(notifiers, { sms, smsValues, email }) {
  const results = [];
  if (notifiers.sms) {
    try {
      await notifiers.sms.send({ text: sms, values: smsValues });
      results.push("sms ok");
    } catch (e) {
      results.push(`sms FAILED: ${e.message}`);
    }
  }
  if (notifiers.email) {
    try {
      await notifiers.email.send(email);
      results.push("email ok");
    } catch (e) {
      results.push(`email FAILED: ${e.message}`);
    }
  }
  if (!results.length) results.push("no channel configured (set IPPanel and/or SMTP settings)");
  return results;
}

async function fetchServers(cfg) {
  const client = new NabicClient(cfg.nabic);
  const landing = await client.login();
  const servers = await readTraffic(client, landing);
  if (!servers.length) throw new Error("Logged in, but found no traffic figures on the dashboard.");
  return servers;
}

/**
 * Saving is best-effort: the running process keeps `state` in memory anyway,
 * so without a writable disk (a plain Darkube app) the only cost is one repeat
 * alert after a restart while a server is still low.
 */
let saveWarned = false;
function persist(cfg, state) {
  try {
    saveState(cfg.stateFile, state);
  } catch (e) {
    if (!saveWarned) log(`note: can't save ${cfg.stateFile} (${e.code ?? e.message}); keeping alert history in memory`);
    saveWarned = true;
  }
}

/** One full check: read traffic, alert on anything below the threshold. `state` is updated in place. */
async function checkOnce(cfg, notifiers, state) {
  const now = Date.now();

  let servers;
  try {
    servers = await fetchServers(cfg);
  } catch (error) {
    state.failures.count += 1;
    log(`check failed (${state.failures.count} in a row): ${error.message}`);
    // A silent monitor is worse than none: after a few failures in a row,
    // email (not SMS, to save credit) — at most once a day.
    const last = state.failures.lastEmailAt ? Date.parse(state.failures.lastEmailAt) : 0;
    if (
      notifiers.email &&
      state.failures.count >= cfg.failuresBeforeEmail &&
      now - last >= 24 * HOUR
    ) {
      try {
        await notifiers.email.send({
          subject: "Nabic traffic monitor cannot read your traffic",
          text:
            `The last ${state.failures.count} checks failed.\n\nLast error: ${error.message}\n\n` +
            `Until this is fixed you will NOT get low-traffic alerts.`,
        });
        state.failures.lastEmailAt = new Date(now).toISOString();
        log("sent failure email");
      } catch (e) {
        log(`failure email FAILED: ${e.message}`);
      }
    }
    persist(cfg, state);
    return false;
  }

  state.failures = { count: 0, lastEmailAt: null };

  for (const server of servers) {
    const key = server.id ?? server.name;
    const prev = state.servers[key] ?? {};
    const low = server.remainingGb < cfg.thresholdGb;
    log(`${server.name}: ${formatGb(server.remainingGb)} GB remaining${low ? "  ← below threshold" : ""}`);

    const entry = { name: server.name, remainingGb: server.remainingGb, checkedAt: new Date(now).toISOString() };

    if (!low) {
      if (prev.alertedAt) log(`${server.name}: back above ${cfg.thresholdGb} GB, alert cleared`);
      state.servers[key] = entry; // drops alertedAt, so the next drop alerts again
      continue;
    }

    const lastAlert = prev.alertedAt ? Date.parse(prev.alertedAt) : 0;
    const remindDue = cfg.remindEveryHours > 0 && now - lastAlert >= cfg.remindEveryHours * HOUR;
    if (!prev.alertedAt || remindDue) {
      const msg = lowTrafficMessages(server, cfg);
      const results = await notify(notifiers, {
        sms: msg.sms,
        smsValues: { remaining: formatGb(server.remainingGb), server: server.name },
        email: msg.email,
      });
      log(`${server.name}: alert → ${results.join(", ")}`);
      const anySent = results.some((r) => r.endsWith(" ok"));
      entry.alertedAt = anySent ? new Date(now).toISOString() : prev.alertedAt;
    } else {
      entry.alertedAt = prev.alertedAt;
    }
    state.servers[key] = entry;
  }

  persist(cfg, state);
  return true;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const cfg = loadConfig();
  const notifiers = makeNotifiers(cfg);

  if (args.has("--dump")) {
    const client = new NabicClient(cfg.nabic);
    const landing = await client.login();
    const dir = path.join(ROOT, "data");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "dashboard.html"), landing.body);
    log(`logged in; landed on ${landing.url}`);
    log(`saved ${path.join(dir, "dashboard.html")} (${landing.body.length} bytes)`);
    return;
  }

  if (args.has("--check")) {
    const servers = await fetchServers(cfg);
    for (const s of servers) {
      console.log(
        `${s.name}: ${formatGb(s.remainingGb)} GB remaining` +
          (s.totalGb != null ? ` of ${formatGb(s.totalGb)} GB` : "") +
          (s.packageStatus ? ` · package ${s.packageStatus}` : "") +
          (s.remainingGb < cfg.thresholdGb ? `  ← below ${cfg.thresholdGb} GB` : "")
      );
    }
    const on = enabledChannels(cfg);
    console.log(
      `Alerts below ${cfg.thresholdGb} GB go to: ` +
        ([
          on.sms ? `SMS ${cfg.sms.recipients.join(", ")} (IPPanel ${notifiers.sms.mode})` : null,
          on.email ? `email ${cfg.email.to}` : null,
        ]
          .filter(Boolean)
          .join(" and ") || "nobody")
    );
    if (notifiers.sms) console.log(`SMS ${await smsLineNote(notifiers.sms)}`);
    if (!on.sms && !on.email) {
      console.error("No SMS or email is configured: set the IPPANEL_* and/or SMTP_* settings.");
      process.exitCode = 3;
    }
    return;
  }

  if (args.has("--test-sms")) {
    if (!notifiers.sms) throw new Error("SMS not configured: set IPPANEL_API_KEY and ALERT_SMS_TO");
    await notifiers.sms.send({
      text: "تست مانیتور ترافیک نابیک: پیامک‌ها درست کار می‌کنند.",
      values: { remaining: "123", server: "test" },
    });
    log(`test SMS sent (${notifiers.sms.mode}) to ${cfg.sms.recipients.join(", ")} from ${await smsLineNote(notifiers.sms)}`);
    return;
  }

  if (args.has("--test-email")) {
    if (!notifiers.email) throw new Error("Email not configured: set SMTP_HOST and ALERT_EMAIL_TO");
    await notifiers.email.send({
      subject: "Nabic traffic monitor: test email",
      text: "If you can read this, low-traffic emails will reach you.",
    });
    log(`test email sent to ${cfg.email.to}`);
    return;
  }

  const on = enabledChannels(cfg);
  log(
    `threshold ${cfg.thresholdGb} GB · sms ${on.sms ? `${notifiers.sms.mode} to ${cfg.sms.recipients.join(", ")}` : "off"}` +
      ` · email ${on.email ? `to ${cfg.email.to}` : "off"}`
  );
  if (notifiers.sms) log(`SMS ${await smsLineNote(notifiers.sms)}`);
  if (!on.sms && !on.email) {
    log("WARNING: no SMS or email is configured, so alerts will reach nobody. Set the IPPANEL_* and/or SMTP_* variables.");
  }

  const state = loadState(cfg.stateFile);

  if (args.has("--once")) {
    const ok = await checkOnce(cfg, notifiers, state);
    process.exitCode = ok ? 0 : 2;
    return;
  }

  const health = { ok: true, startedAt: new Date().toISOString(), lastCheckAt: null, lastCheckOk: null };
  if (process.env.PORT) startHealthServer(Number(process.env.PORT), health);

  log(`checking every ${cfg.checkEveryMinutes} min`);
  for (;;) {
    const ok = await checkOnce(cfg, notifiers, state).catch((e) => {
      log(`unexpected error: ${e.stack ?? e}`);
      return false;
    });
    health.lastCheckAt = new Date().toISOString();
    health.lastCheckOk = ok;
    await new Promise((r) => setTimeout(r, cfg.checkEveryMinutes * 60_000));
  }
}

/**
 * For hosts that want a port and a readiness check (Darkube): every path
 * answers 200 with when the last check ran. No traffic figures are exposed.
 * It stays 200 even when the Nabic site is down, so a panel outage never
 * gets the monitor restarted.
 */
function startHealthServer(port, health) {
  http
    .createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(health));
    })
    .on("error", (e) => log(`health endpoint disabled: ${e.message}`))
    .listen(port, () => log(`health endpoint on port ${port}`));
}

main().catch((e) => {
  console.error(new Date().toISOString(), e.message);
  process.exitCode = 1;
});
