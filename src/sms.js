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
 * The real outcome is in `meta.status` (a boolean), not the HTTP status, so the
 * envelope is what gets trusted — same as in the aggregator.
 */

const ENDPOINT = process.env.IPPANEL_ENDPOINT || "https://edge.ippanel.com/v1/api/send";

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

/** A line number: E.164 as given, or a domestic line like 3000505 / 983000505. */
function senderLine(input) {
  const s = String(input).trim();
  if (s.startsWith("+")) return s;
  if (s.startsWith("98")) return `+${s}`;
  if (s.startsWith("0")) return `+98${s.slice(1)}`;
  return `+98${s}`;
}

async function post(apiKey, body) {
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        // Raw key: IPPanel takes neither a "Bearer" nor an "AccessKey" prefix.
        Authorization: apiKey,
      },
      body: JSON.stringify(body),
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
    `IPPanel rejected the SMS (HTTP ${res.status}${
      meta?.message_code ? `, code ${meta.message_code}` : ""
    }): ${reason}${fields ? ` (${fields})` : ""}`
  );
}

export class IpPanelSms {
  constructor(cfg) {
    this.apiKey = cfg.apiKey;
    this.from = senderLine(cfg.fromNumber);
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
   * Send one alert. `text` is used for plain-text sends; `values` fill the
   * pattern's placeholders for pattern sends.
   */
  async send({ text, values }) {
    if (this.mode === "webservice") {
      await post(this.apiKey, {
        sending_type: "webservice",
        from_number: this.from,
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
      await post(this.apiKey, {
        sending_type: "pattern",
        from_number: this.from,
        code: this.patternCode,
        recipients: [recipient],
        params,
      });
    }
  }
}
