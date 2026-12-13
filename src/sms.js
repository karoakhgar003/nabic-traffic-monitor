/**
 * SMS through IPPanel's Edge API — the same provider the AI Aggregator uses.
 *
 * Two ways to send, picked by whether IPPANEL_PATTERN_CODE is set:
 *
 *  - pattern    (recommended) a template you register and get approved in the
 *               IPPanel panel, e.g.
 *                 "ترافیک سرور %server% در حال اتمام است، شارژش کن"
 *               Only the values travel; delivery is reliable even to numbers that
 *               block advertising SMS. One recipient per request.
 *  - webservice plain text from your line. No approval needed, but service lines
 *               may be filtered for numbers on the ad blacklist.
 *
 * The sender line (IPPANEL_FROM_NUMBER) is optional: left empty, the first line
 * on the account is looked up once with the same API key.
 *
 * The real outcome is in `meta.status` (a boolean), not the HTTP status, so the
 * envelope is what gets trusted — same as in the aggregator.
 */

const SEND_URL = process.env.IPPANEL_ENDPOINT || "https://edge.ippanel.com/v1/api/send";
const NUMBERS_URL = SEND_URL.replace(/\/send$/, "/number/numbers?page=1&per_page=50");

/** 09xxxxxxxxx / +98… / 98… → +989xxxxxxxxx, or null. */
export function toE164(input) {
  let digits = String(input)
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[^\d+]/g, "");
  if (digits.startsWith("+98")) digits = "0" + digits.slice(3);
  else if (digits.startsWith("0098")) digits = "0" + digits.slice(4);
  else if (digits.startsWith("98") && digits.length === 12) digits = "0" + digits.slice(2);
  else if (digits.startsWith("9") && digits.length === 10) digits = "0" + digits;
  return /^09\d{9}$/.test(digits) ? `+98${digits.slice(1)}` : null;
}

/**
 * A line number as E.164 (+98…), from "+983000505", "983000505", "03000505" or
 * "3000505". Null when there is no real number in it: IPPanel's line list has
 * entries that are only a prefix or a name.
 */
function senderLine(input) {
  const s = String(input ?? "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[^\d+]/g, "");
  let line;
  if (s.startsWith("+")) line = s;
  else if (s.startsWith("98")) line = `+${s}`;
  else if (s.startsWith("0")) line = `+98${s.slice(1)}`;
  else line = `+98${s}`;
  return /^\+98\d{4,}$/.test(line) ? line : null;
}

/** One Edge API call; returns `data`, or throws with IPPanel's own reason. */
async function call(apiKey, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        // Raw key: IPPanel takes neither a "Bearer" nor an "AccessKey" prefix.
        Authorization: apiKey,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(`IPPanel request failed: ${error?.message ?? error}`);
  }

  const raw = await res.text();
  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Non-JSON body: fall through to the raw text below.
  }
  if (res.ok && payload?.meta?.status === true) return payload.data;

  const meta = payload?.meta;
  const fields = meta?.errors
    ? Object.entries(meta.errors)
        .map(([k, v]) => `${k}: ${[].concat(v).join(", ")}`)
        .join("; ")
    : "";
  const reason = meta?.message?.trim() || raw.trim().slice(0, 300) || "no body";
  throw new Error(
    `IPPanel rejected the request (HTTP ${res.status}${
      meta?.message_code ? `, code ${meta.message_code}` : ""
    }): ${reason}${fields ? ` (${fields})` : ""}`
  );
}

export class IpPanelSms {
  constructor(cfg) {
    this.apiKey = cfg.apiKey;
    this.from = null;
    if (cfg.fromNumber) {
      this.from = senderLine(cfg.fromNumber);
      if (!this.from) throw new Error(`IPPANEL_FROM_NUMBER is not a line number: "${cfg.fromNumber}"`);
    }
    this.patternCode = cfg.patternCode;
    this.remainingParam = cfg.patternRemainingParam;
    this.serverParam = cfg.patternServerParam;
    this.recipients = cfg.recipients.map((r) => {
      const e164 = toE164(r);
      if (!e164) throw new Error(`ALERT_SMS_TO: not a valid Iranian mobile number: ${r}`);
      return e164;
    });
  }

  get mode() {
    return this.patternCode ? "pattern" : "webservice";
  }

  /**
   * The sender line: IPPANEL_FROM_NUMBER, or else the account's only line.
   * IPPanel's list can also hold shared public lines your account may not send
   * from, so with several lines nothing is guessed: it throws and names them.
   * Returns { line, all } so callers can say where the line came from.
   */
  async senderLine() {
    if (this.from) return { line: this.from, all: null };
    const data = await call(this.apiKey, NUMBERS_URL);
    const all = [
      ...new Set(
        (Array.isArray(data) ? data : [])
          .map((n) => senderLine(n?.number))
          .filter(Boolean)
      ),
    ];
    if (!all.length) {
      throw new Error("IPPanel lists no sender line for this key. Set IPPANEL_FROM_NUMBER to your line.");
    }
    if (all.length > 1) {
      throw new Error(
        `IPPanel lists ${all.length} lines (${all.join(", ")}), so the monitor won't guess. ` +
          `Set IPPANEL_FROM_NUMBER to the line you send from, e.g. the AI Aggregator's IPPANEL_FROM_NUMBER.`
      );
    }
    this.from = all[0];
    return { line: this.from, all };
  }

  /**
   * Send one alert. `text` is used for plain-text sends; `values` fill the
   * pattern's placeholders for pattern sends.
   */
  async send({ text, values }) {
    const { line } = await this.senderLine();

    if (this.mode === "webservice") {
      await call(this.apiKey, SEND_URL, {
        sending_type: "webservice",
        from_number: line,
        message: text,
        params: { recipients: this.recipients },
      });
      return;
    }

    // Only the placeholders the pattern has: IPPanel checks them against it.
    const params = {};
    if (this.serverParam) params[this.serverParam] = String(values.server);
    if (this.remainingParam) params[this.remainingParam] = String(values.remaining);
    // The pattern endpoint takes exactly one recipient per request.
    for (const recipient of this.recipients) {
      await call(this.apiKey, SEND_URL, {
        sending_type: "pattern",
        from_number: line,
        code: this.patternCode,
        recipients: [recipient],
        params,
      });
    }
  }
}
