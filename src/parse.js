/**
 * Turns the logged-in Nabic page into
 *   [{ id, name, remainingGb, usedGb, totalGb, packageStatus, powerOn }].
 *
 * /servers/ renders every server as a list item that carries all its figures
 * as data attributes (the details table is just filled from them by script):
 *
 *   <li class="server" data-id="2007" data-ip="85.133.221.177"
 *       data-lp="5000.0 GB" data-package-status="active" data-power-status="1"
 *       data-re="3854.111 GB" data-tu="1245.889 GB" data-tp="5100.0 GB">
 *
 *   re = remaining · tu = total usage · tp = total package · lp = last package
 */

const UNIT_TO_GB = {
  tb: 1024, tib: 1024, "ترابایت": 1024,
  gb: 1, gib: 1, "گیگابایت": 1, "گیگ": 1,
  mb: 1 / 1024, mib: 1 / 1024, "مگابایت": 1 / 1024,
  kb: 1 / 1024 ** 2, kib: 1 / 1024 ** 2, "کیلوبایت": 1 / 1024 ** 2,
};

const AMOUNT = /(-?[\d۰-۹٠-٩][\d۰-۹٠-٩,٬.٫]*)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|ترابایت|گیگابایت|گیگ|مگابایت|کیلوبایت)?/i;

function toEnDigits(s) {
  return s
    .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/٫/g, ".")
    .replace(/[٬,]/g, "");
}

/** "3854.111 GB" → 3854.111, "1.5 TB" → 1536; a bare number is taken as GB. Null if none. */
export function amountToGb(text) {
  const m = String(text ?? "").match(AMOUNT);
  if (!m) return null;
  const value = Number(toEnDigits(m[1]));
  const factor = m[2] ? UNIT_TO_GB[m[2].toLowerCase()] : 1;
  return Number.isFinite(value) && factor ? value * factor : null;
}

export function formatGb(gb) {
  // One decimal, so 299.6 never shows as "300" next to a 300 GB threshold.
  return String(Math.round(gb * 10) / 10);
}

function decode(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** All attributes of one start tag, as a plain object. */
function attributes(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? "");
  }
  return out;
}

/** Servers listed on the page, or [] if there are none. */
export function parseServers(html) {
  const servers = [];
  for (const [tag] of html.matchAll(/<li\b[^>]*>/gi)) {
    const a = attributes(tag);
    if (!(a.class ?? "").split(/\s+/).includes("server")) continue;
    const remainingGb = amountToGb(a["data-re"]);
    if (remainingGb == null) {
      throw new Error(`Server ${a["data-ip"] ?? a["data-id"] ?? "?"} has no readable remaining traffic (data-re="${a["data-re"] ?? ""}")`);
    }
    servers.push({
      id: a["data-id"] || a["data-ip"],
      name: a["data-ip"] || `server ${a["data-id"]}`,
      remainingGb,
      usedGb: amountToGb(a["data-tu"]),
      totalGb: amountToGb(a["data-tp"]),
      packageStatus: a["data-package-status"] || null,
      powerOn: a["data-power-status"] == null ? null : a["data-power-status"] !== "-1",
    });
  }
  return servers;
}

/**
 * @param {import("./nabic.js").NabicClient} client logged-in client
 * @param {{ body: string, url: string }} landing the page shown after login
 */
export async function readTraffic(client, landing) {
  let servers = parseServers(landing.body);
  if (!servers.length) {
    // Login normally lands on /servers/; ask for it directly if it didn't.
    const page = await client.get("/servers/");
    servers = parseServers(page.body);
  }
  return servers;
}
