/**
 * Talks to monitoring.nabic.net — a Django site with a classic form login:
 *   GET  /   → csrftoken cookie + csrfmiddlewaretoken hidden field
 *   POST /   → sessionid cookie and a redirect to the dashboard
 * There is no API, so the dashboard HTML is fetched and parsed.
 */

const UA = "nabic-traffic-monitor/1.0";

class CookieJar {
  #cookies = new Map();

  absorb(res) {
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      // Django deletes a cookie by sending it empty with a past expiry.
      if (value === "" || value === '""') this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
  }

  get(name) {
    return this.#cookies.get(name);
  }

  header() {
    return [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export class NabicClient {
  constructor({ baseUrl, username, password }) {
    this.baseUrl = baseUrl;
    this.username = username;
    this.password = password;
    this.jar = new CookieJar();
  }

  /** fetch with the cookie jar, following redirects by hand so no cookie is lost. */
  async request(url, init = {}, hops = 0) {
    const res = await fetch(new URL(url, this.baseUrl), {
      ...init,
      redirect: "manual",
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
        ...(init.headers ?? {}),
        Cookie: this.jar.header(),
      },
      signal: AbortSignal.timeout(30_000),
    });
    this.jar.absorb(res);

    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      if (hops >= 5) throw new Error("Too many redirects");
      const next = new URL(res.headers.get("location"), res.url || new URL(url, this.baseUrl));
      return this.request(next.href, { method: "GET" }, hops + 1);
    }
    const body = await res.text();
    return { status: res.status, url: res.url || new URL(url, this.baseUrl).href, body };
  }

  /** Log in and return the page the site lands on (the dashboard). */
  async login() {
    const loginPage = await this.request("/");
    if (loginPage.status !== 200) {
      throw new Error(`Login page answered HTTP ${loginPage.status}`);
    }
    const csrf =
      loginPage.body.match(/name=["']csrfmiddlewaretoken["']\s+value=["']([^"']+)/)?.[1] ??
      this.jar.get("csrftoken");
    if (!csrf) throw new Error("No CSRF token on the login page — has the site changed?");

    const form = new URLSearchParams({
      csrfmiddlewaretoken: csrf,
      username: this.username,
      password: this.password,
    });
    const landing = await this.request(loginPage.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: loginPage.url,
        Origin: new URL(loginPage.url).origin,
      },
      body: form.toString(),
    });

    if (isLoginForm(landing.body)) {
      throw new Error("Login failed: the site showed the login form again (check NABIC_USERNAME / NABIC_PASSWORD).");
    }
    if (landing.status !== 200) {
      throw new Error(`After login the site answered HTTP ${landing.status}`);
    }
    return landing;
  }

  /** GET a page while logged in. */
  async get(pathOrUrl) {
    const page = await this.request(pathOrUrl);
    if (isLoginForm(page.body)) throw new Error(`Session not accepted for ${pathOrUrl}`);
    return page;
  }
}

export function isLoginForm(html) {
  return /<input[^>]+type=["']password["']/i.test(html) && /csrfmiddlewaretoken/.test(html);
}
