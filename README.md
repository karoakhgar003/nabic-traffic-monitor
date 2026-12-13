# Nabic traffic monitor

Logs in to [monitoring.nabic.net](http://monitoring.nabic.net) every 30 minutes,
reads how much traffic each of your servers has left, and when one drops
**below 300 GB** sends you an **SMS (IPPanel)** and an **email**.

- Each server is checked on its own; the alert names its IP.
- One alert per drop, then a reminder every 24 h while it stays low.
  Recharging above 300 GB resets it.
- If checks keep failing (wrong password, site changed), you get an email,
  so the monitor never dies silently.

## Deploy on Hamravesh (Darkube)

Same flow as Melkdooni: Darkube builds the `Dockerfile` straight from GitHub.

### 1. Put the code on GitHub

Create an **empty private** repository on github.com named
`nabic-traffic-monitor` (no README, no .gitignore), then:

```powershell
cd E:\Projects\nabic-traffic-monitor
git remote add origin https://github.com/<your-user>/nabic-traffic-monitor.git
git push -u origin main
```

No passwords are in the code; they go into Hamravesh in step 4.

### 2. Get your IPPanel values

IPPanel ([ippanel.com](https://ippanel.com)) is the SMS service your AI
Aggregator uses for its login codes. The monitor needs:

- `IPPANEL_API_KEY` (required): an Access Key, from the IPPanel panel →
  Developers (توسعه‌دهندگان) → Access Keys. Or copy it from the AI
  Aggregator server's `.env.production`.
- `IPPANEL_FROM_NUMBER`: the line the SMS is sent from. Use the same one as
  the AI Aggregator's `IPPANEL_FROM_NUMBER` (in its server's
  `.env.production`). IPPanel's line list also holds shared public lines your
  account may not be allowed to use, so the monitor only fills this in by itself
  when the account has exactly one line; otherwise its log says
  `SMS NOT READY` and lists the lines.

**Don't** copy the AI Aggregator's `IPPANEL_PATTERN_CODE`: that pattern is the
login-code message.

### 3. Get a Gmail App Password

Google Account → Security → 2-Step Verification → App passwords → create one.
It is 16 letters. Your normal Gmail password will not work.

### 4. Create the app in Darkube

In the Hamravesh console, create an app → **Git source** → GitHub:

| Field | Value |
|---|---|
| Repository / branch | `nabic-traffic-monitor` / `main` (if it's not listed, give the Hamravesh GitHub App access to it) |
| Dockerfile path | `./Dockerfile` |
| Auto deploy after push | on |
| Service port | `8080` |
| Readiness probe (health check) | `/health` |
| Plan | the smallest: 128 MB RAM, 100 millicores CPU, 1 replica |
| Disk | none needed |

**Environment variables:** your settings are in `.env` in this folder (it is
not in git; `.env.example` lists every option). Add each line to the app's
environment variables section: the name is left of the first `=`, the value is
everything after it. If Darkube's bulk paste takes `NAME=value` lines, paste
the whole file. The variables are:

| Variable | What |
|---|---|
| `NABIC_USERNAME`, `NABIC_PASSWORD` | your monitoring panel login (already filled in) |
| `ALERT_SMS_TO` | the mobile that gets the SMS (filled in with your panel number; change if needed) |
| `IPPANEL_API_KEY` | from step 2 (`IPPANEL_FROM_NUMBER` can stay empty) |
| `SMTP_USER` | the Gmail address that sends the alert |
| `SMTP_PASS` | the App Password from step 3 |
| `ALERT_EMAIL_TO` | where the alert email goes (can be the same Gmail) |

Optional: `THRESHOLD_GB` (default 300), `CHECK_INTERVAL_MINUTES` (30),
`REMIND_EVERY_HOURS` (24, 0 = no reminders), `IPPANEL_PATTERN_CODE` (see below).

### 5. Check it works

**Logs** tab. Within a minute you should see something like:

```
threshold 300 GB · sms webservice to 09xxxxxxxxx · email to you@gmail.com
85.133.221.177: 3854.1 GB remaining
94.183.227.177: 3781.3 GB remaining
```

That proves the panel login works. Then in the **Terminal** tab run:

```
node src/monitor.js --test-sms
node src/monitor.js --test-email
```

You should get a test SMS and a test email. Each command prints the exact
error if not.

- *SMS says the sender line is invalid*: leave `IPPANEL_FROM_NUMBER` empty, or
  set it to one of the lines the log lists.
- *SMS accepted but never arrives*: plain-text SMS can be filtered; use a
  pattern (below).
- *Email times out*: Hamravesh is inside Iran, and Gmail's mail servers can
  be unreachable from there. Use an Iranian mailbox's SMTP instead (set
  `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`), or rely on SMS.

### Changing settings later

Edit the environment variables in Darkube; the app restarts with them. A
`git push` to `main` redeploys the code.

After a restart the monitor forgets what it already sent, so a server that is
still below 300 GB gets one more alert. Nothing else is lost.

## SMS pattern (optional, more reliable)

By default the SMS is plain text from your line. To make delivery reliable,
create a pattern in the IPPanel panel with this text, and one variable named
`server` of type **string** (the value is an IP, so it has dots):

```
ترافیک سرور %server% در حال اتمام است، شارژش کن
```

Once IPPanel approves it, add `IPPANEL_PATTERN_CODE` with its code to the
app's environment variables. Nothing else is needed for this pattern.

A different pattern: if it also shows the GB left as `%remaining%`, set
`IPPANEL_PATTERN_PARAM=remaining` (string type, since values look like
`287.5`); if it has no `%server%`, set `IPPANEL_PATTERN_SERVER_PARAM` to empty.

## Files

- `Dockerfile`: the image Darkube builds (Node 22, runs as a non-root user)
- `src/monitor.js`: entry point, alert rules, health endpoint on `PORT`
- `src/nabic.js`: Django form login with a cookie jar
- `src/parse.js`: reads each server's figures from the `/servers/` page
- `src/sms.js`: IPPanel Edge API (pattern or plain-text send)
- `src/email.js`: SMTP via nodemailer
- `.env.example`: every setting, with notes
