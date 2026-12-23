# Deploying and operating betgaffer.com

Operator guide. The site is a static build of this repository served by **Cloudflare Pages**, plus one
Pages Function (`functions/api/waitlist.js`) backed by **D1** (plus `/join/[code]`). Work through the sections in
order the first time; sections 11–12 are for after launch.

Cloudflare moves settings around its dashboard from time to time. Where a menu path below doesn't
match what you see, search the dashboard for the setting's name.

Commands are written for Git Bash (or any POSIX shell) with Node.js 22.

---

## 1. DNS: move betgaffer.com to Cloudflare

The registrar is **INWX GmbH** (per RDAP), sold through a reseller: the domain is managed in the
**Go54** (formerly WhoGoHost) client area unless you hold your own INWX account. The current
nameservers, `nsc.go54.com` and `nsd.go54.com`, serve Go54's default hosting records (`A` for the
apex, `www` and `mail`, an `MX` and an SPF `TXT`). None of them is wanted.

- [ ] Cloudflare dashboard → Domains → **Onboard a domain** → `betgaffer.com` → **Free** plan.
- [ ] Review DNS records: **delete every imported record**. Pages (section 4) and Email Routing
      (section 8) create the right ones; a leftover apex/`www` `A` record blocks the custom domain,
      and a leftover `MX` blocks Email Routing.
- [ ] Note the two nameservers Cloudflare assigns (`<name>.ns.cloudflare.com`).
- [ ] DNSSEC must be off before the switch: `nslookup -type=DS betgaffer.com 1.1.1.1` returns no DS
      record (it is unsigned today). If one appears, remove it at the registrar first (INWX: menu
      **DNSSEC**). Re-enable DNSSEC later from Cloudflare → DNS → Settings and add its DS record at
      the registrar.
- [ ] Change the nameservers to the two Cloudflare ones. Go54: **Domains → My Domains → ⋮ → Manage
      Nameservers → Change Nameservers**. Own INWX account: **Domain list → action menu → External
      name servers → Nameserver → External Nameservers** → Save (INWX: 3–48 hours).
- [ ] Wait until Cloudflare shows the zone as **Active** (minutes to a day; a Free zone still
      Pending after 28 days is deleted). Check with `nslookup -type=ns betgaffer.com 1.1.1.1`.

## 2. Fill in the operator's identity

The legal pages name the operator, so **the build refuses to run** until these are set in
`site/config.js` (`operator`):

| Field | Required | Notes |
|---|---|---|
| `legal_name` | yes | The person or company that runs Bet Gaffer |
| `address` | yes | A postal address; it is published on the legal pages |
| `contact_email` | yes | Plain address: `contact@betgaffer.com` (set up in section 8) |
| `rc_number` | no | CAC registration number, if any |
| `privacy_email` | no | Leave `null`: it defaults to `contact_email`, so one address serves both |
| `mailbox_provider` | no | Who hosts the inbox mail is forwarded to, e.g. `Google (Gmail)`; named in the privacy policy |

- [ ] Fill the fields, run the tests and a local build, then commit and push:

```sh
node --test "tests/*.test.js"
node site/build.mjs
```

With a field missing the build stops with, for example:

```
build failed: site/config.js: operator identity incomplete; set operator.legal_name, operator.address, operator.contact_email (missing: legal_name, address, contact_email). The legal pages cannot be published with placeholders.
```

These values are public the moment they are pushed: this repository is public.

**Prices.** `pricing.tiers` in `site/config.js` holds the published plans (`{ name, monthly }`,
monthly in whole naira) and `pricing.show_prices` is `true`. To withdraw the figures, set
`show_prices: false`; the features page then states the pricing model without them. The build
refuses `show_prices: true` while `tiers` is empty.

## 3. Create the Pages project

- [ ] Workers & Pages → **Create application** → **Pages** tab → **Import an existing Git
      repository** (older wording: Connect to Git). The screen opens on Workers; do not create a
      Worker. Install the **Cloudflare Workers and Pages** GitHub app with **Only select
      repositories** → `geezerz/betgaffer-site`.
- [ ] Production branch: `main`.
- [ ] Framework preset: **None**. Build command: `npm run build`. Build output directory: `dist`.
      Root directory: `/` (leave empty).
- [ ] Node version comes from `.node-version` (`22`). If the build log shows an older Node, add the
      build variable `NODE_VERSION` = `22`.
- [ ] Save and deploy. The first build must succeed (section 2 done). The site is now on
      `https://<project>.pages.dev`.
- [ ] **Preview deployments OFF:** Settings → Build → **Branch control** (Cloudflare's docs: Builds &
      deployments → Configure Production deployments) → keep **Enable automatic production branch
      deployments** ticked → Preview branch: **None**. Pushes to other branches must never get a
      public URL.
- [ ] **Build-failure notifications ON:** Alerts (older: Notifications) → **Create an Alert** →
      **Pages: Project updates** → this project, environment Production, event **Deployment
      failed** → your email. A build that refuses bad data otherwise leaves the site silently stale.
- [ ] **Fail open:** Settings → Runtime → **Fail open / closed** → Fail open, so the pages stay up
      if the Free plan's daily Functions allowance is ever exhausted (only the waitlist stops).

## 4. Custom domain

- [ ] Pages project → **Custom domains** → **Set up a domain** → `betgaffer.com`, then again for
      `www.betgaffer.com`. Cloudflare creates both DNS records; never add a `CNAME` to `pages.dev`
      by hand (it fails with 522).
- [ ] Rules → **Overview** → **Create rule** → **Redirect Rule** → Wildcard pattern, Request URL
      `http*://www.betgaffer.com/*` → Target URL `https://betgaffer.com/${2}`, **301**, **Preserve
      query string** on (or the template **Redirect from WWW to root**, which matches `https://www.*`
      only). The waitlist only answers on the apex, so `www` must redirect, not serve.
- [ ] SSL/TLS → Edge Certificates: **Always Use HTTPS** on, **Minimum TLS Version** 1.2. Leave
      Cloudflare's HSTS setting off (the site sends its own header) and never enable preload.

## 5. Waitlist storage and settings

- [ ] Storage & databases → **D1** → **Create database** `betgaffer-waitlist`, then create the one table:
      open it → **Console** → paste `d1/0001_joins.sql` → **Execute** (or
      `wrangler d1 execute betgaffer-waitlist --remote --file d1/0001_joins.sql`).
- [ ] Pages project → Settings → **Bindings** → **Production** → D1 database: variable name `DB`,
      database `betgaffer-waitlist`. Do not bind it in Preview.
- [ ] One-off import of the existing KV records (sign-up order becomes ids 1..n): export the `e:` values
      to `kv-export.json` (`[{"email","ts"}, ...]`), then
      `node tools/kv-to-d1.mjs kv-export.json <secret file> > import.sql` (the secret file is the one
      `node tools/new-secret.mjs <file outside every repo>` wrote; it prints only "written, length 64") and
      paste `import.sql` into the D1 **Console** (or `wrangler d1 execute betgaffer-waitlist --remote --file import.sql`).
      The import uses ids 1..n, so it runs BEFORE this branch deploys: a join written to D1 first would take id 1
      and the import's `INSERT OR IGNORE` would drop the record it collides with. Deploy straight after; then
      compare the KV key count with the export (shortcut: a join landing in KV between the export and the deploy
      is added by hand without an id, so it ranks after anyone who joined on D1 first; fine at today's volume).
      `WAITLIST_SECRET` cannot be read back from Cloudflare: when the import is signed with a new secret, set the
      same value here before deploying (no personal link exists before this branch, so nothing breaks).
      Delete both files afterwards (they hold addresses); leave the KV namespace read-only until the D1 count
      matches, then remove it.
- [ ] Settings → **Variables and Secrets** → **Production** → **Add**:
  - [ ] `WAITLIST_HOST` = `betgaffer.com` (plain text). Any other host, including
        `<project>.pages.dev`, gets 503 from the waitlist — those hosts bypass the WAF rule.
  - [ ] `WAITLIST_SECRET` = 32 or more random characters, type **Secret** (encrypted). Generate it into a file
        outside every repo, never on screen, and paste it from that file:

```sh
node tools/new-secret.mjs C:/Users/<you>/Desktop/betgaffer-secrets/waitlist_secret.txt   # prints only "written, length 64"
```

  - [ ] `STREAKS_KEY` = base64 of 32 random bytes, type **Secret** (opens `streaks/gated.json` for `/api/gate`; the
        publisher encrypts with the same key). Generate it into a file outside every repo, never on screen, and
        paste it from that file; the publisher reads the same file:

```sh
node tools/new-secret.mjs --key C:/Users/<you>/Desktop/betgaffer-secrets/streaks_key.txt   # prints only "written, length 44"
```

  - [ ] `STREAKS_KEY` = base64 of 32 random bytes, type **Secret** (opens `streaks/gated.json` for `/api/gate`; the
        publisher encrypts with the same key). Generate it into a file outside every repo, never on screen, and
        paste it from that file; the publisher reads the same file:

```sh
node tools/new-secret.mjs --key C:/Users/<you>/Desktop/betgaffer-secrets/streaks_key.txt   # prints only "written, length 44"
```

- [ ] Bindings and variables apply to **new** deployments only: Deployments → latest production →
      **⋯** → **Retry deployment** (or push a commit).

**Reading the referral counts** (operator, D1 console or `wrangler d1 execute betgaffer-waitlist --remote --command "..."`):
`SELECT j.id, j.email, j.referrals, r.email AS referred_by FROM joins j LEFT JOIN joins r ON r.ref_code = j.referred_by ORDER BY j.referrals DESC, j.id`.
Invite order (rank) is read here at invite time: `MIN(referrals, 20) DESC, id ASC`. No page shows a place, a link or a count
(6c Security 12-21: with no email check, any of them would tell a stranger whether an address is on the list; D681).
A successful join, new or existing, answers the same and sets `bg_fl` (HttpOnly) and `bg_fl_h`, 180 days: the device is
recognised (streak boards open via `/api/gate`, forms show "You're on the founders list"); the privacy page names both.

Without the `DB` binding, the secret (or a secret under 32 characters) or `WAITLIST_HOST`, the waitlist
answers "temporarily unavailable" (503). It never pretends to succeed.

**Sign-in by email code** (operator D681; 6c Security). Before the deploy that ships `functions/api/signin/*`:
- [ ] D1 → `betgaffer-waitlist` → **Console** → paste `d1/0002_signin.sql` → **Execute** (adds `signin_codes` and `sessions`).
- [ ] Resend → Domains → add `betgaffer.com` → add the DNS records it shows in Cloudflare DNS → **Verify**.
- [ ] Resend → API Keys → Create (Sending access, domain betgaffer.com) → Pages → Settings → Variables and Secrets →
      Production → `RESEND_API_KEY` (type **Secret**). Never paste it anywhere else.
- [ ] Same place: `MAIL_FROM` = `BetGaffer <signin@betgaffer.com>` (plain text).
- [ ] WAF: add `/api/signin/request` and `/api/signin/verify` to the waitlist rate-limiting rule (section 6).
Without `RESEND_API_KEY` or `MAIL_FROM`, `/api/signin/request` answers 503 and sends nothing. Codes live 10 minutes and their
rows go within a day; sessions are kept 30 days after they end. Both are pruned by the Functions themselves.

**Stop these emails** (S533 #1405, Legal). Before the deploy that ships `functions/unsubscribe.js`:
- [ ] D1 → `betgaffer-waitlist` → **Console** → paste `d1/0003_unsubscribe.sql` → **Execute** (adds `joins.unsubscribed_at`).
- [ ] Any marketing send (anything but the one launch invite) skips rows where `unsubscribed_at IS NOT NULL`.
- [ ] Deploying after 2026-12-23? Set `LAST_UPDATED` in `site/content/privacy.js` and `terms.js` (and the pin in tests/content.test.js) to the deploy date (Legal).
## 6. Security settings

These keep the privacy policy true (our only cookies are the first-party ones it lists, none on a first page view) and keep the contact address
readable without JavaScript.

- [ ] **WAF rate-limiting rule** (Security → **Security rules** → Create rule → **Rate limiting
      rules**; older dashboards: Security → WAF → Rate limiting rules; the Free plan allows one):
  - match: URI Path equals `/api/waitlist` **or starts with `/join/`** (also Method equals `POST` where your plan offers the
    Method field — the Free plan matches on Path and Verified Bot only, which is fine: a page view
    costs one GET);
  - counting: per IP, **10 requests per 10 seconds**;
  - action: **Block**, for **1 minute** where your plan allows it (the Free plan's only period and
    timeout are 10 seconds).

  This is the primary limit. The Function's own limit (60 attempts per hour per IP, D561, kept in
  Cloudflare's cache; also 300 places reads, 120 `/join/` opens an hour) is only a per-data-centre backstop. Without
  `WAITLIST_SECRET` the `/join/` route answers 503.
- [ ] **Under Attack Mode: OFF** (zone Overview → Quick Actions; off by default). The old Security
      Level values such as "Essentially Off" no longer exist; Security Level now only toggles Under
      Attack Mode. Any WAF rule action is **Block — never Challenge**: a challenge sets the
      `cf_clearance` cookie.
- [ ] **Email Address Obfuscation: OFF** (Security → **Settings**, filter Client-side abuse; older
      dashboards: Scrape Shield). It is **on by default**. It rewrites the contact address into a
      script-only link, hiding it from readers and reviewers without JavaScript.
- [ ] **Rocket Loader: OFF** (Speed → **Settings** → Content Optimization). It rewrites script tags
      into inline loaders, which the CSP blocks.
- [ ] **Bot Fight Mode: OFF** (Security → **Settings**, filter Bot traffic). It sets a `__cf_bm`
      cookie, and while it is on, JavaScript Detections (a `cf_clearance` cookie and an injected
      script) is forced on too.
- [ ] **Logs that retain IPs: none** for the Pages project — no Logpush job (Workers Paid only), and
      no persistent Workers Logs / observability if the project offers it. The Functions real-time
      log (Deployments → View details → Functions) is fine: Cloudflare does not store it.

## 7. Analytics

- [ ] Pages project → **Metrics** → **Web Analytics** → Enable. Cloudflare injects the beacon on
      the **next deployment** (Retry deployment, or wait for the next publish). It is cookieless, and
      the CSP allows exactly its beacon (`static.cloudflareinsights.com` / `cloudflareinsights.com`).
      Do not also enable zone-level automatic Web Analytics for the domain (double counting).

## 8. Email

- [ ] Compute → Email Service → **Email Routing** (older dashboards: the domain → Email → Email
      Routing) → **Onboard Domain** → `betgaffer.com`. Cloudflare adds 3 MX records, an SPF TXT and a
      DKIM TXT. Any other MX record must be deleted first.
- [ ] **Destination Addresses**: the operator's inbox → verify it from the email Cloudflare sends
      (a rule pointing at an unverified address stays disabled).
- [ ] **Routing Rules** → Create routing rule: `contact@betgaffer.com` → **Send to an email** →
      operator inbox. That is the only address: `privacy_email` defaults to `contact_email`. Leave
      catch-all off.
- [ ] Send a test message to contact@ from a different account before the legal pages go live.
- [ ] Email Routing only receives. Replies go out from the operator's inbox unless a separate SMTP
      sending service is set up for the domain (then merge its `include:` into the one SPF record).

## 9. Google Search Console (for Google sign-in / OAuth verification)

- [ ] Search Console → Add property → **Domain** → `betgaffer.com` → copy the TXT value.
- [ ] Cloudflare DNS → add **TXT** at `betgaffer.com` with that value (it sits beside the SPF TXT
      record; both are fine) → Verify.

## 10. GitHub hardening

The publisher pushes `days/` and `index.json` with a fine-grained GitHub access credential (`contents: write` on
this repository only). That credential can push **anything** to `main`, including a Function that reads the
waitlist, and Pages would deploy it. A stolen credential is therefore a waitlist leak, not just a
defaced card.

- [ ] If your plan offers **push rulesets** with **Restrict file paths** (GitHub currently documents
      them for private and internal organisation repositories), create one on `main` blocking
      `functions/**`, `site/**`, `tests/**`, `package.json`, `.node-version`, `_worker.js`,
      `_routes.json` and `wrangler.*`. Bypass rules are per user, not per credential, so the publisher
      must push as a **different identity** (a GitHub App or a deploy key) with no bypass, while your
      account bypasses; otherwise the rule also blocks you and you disable it to ship site changes.
- [ ] If not available (the likely case for a public repository on a personal account), **accept
      the risk knowingly**, and reduce it:
  - [ ] give the credential the shortest expiry you can live with, scoped to this one repository;
  - [ ] after any unexpected deploy, list commits that touched anything else:
        `git log --format='%h %an %ad %s' --name-only -- . ':!days' ':!index.json'`;
  - [ ] treat a site-code commit you didn't make as an incident: revoke the credential, revert,
        rotate `WAITLIST_SECRET`.
- [ ] **Email privacy:** commits show the author email. Settings → Emails → **Keep my email
      addresses private** and **Block command line pushes that expose my email**; this repository
      commits as `geezerz <18566620+geezerz@users.noreply.github.com>`.

## 11. Post-deploy checks

```sh
H=https://betgaffer.com
for p in / /our-record/ /features/ /privacy/ /terms/ /refunds/ \
         /waitlist/thanks/ /waitlist/invalid/ /waitlist/slow-down/ /waitlist/unavailable/ \
         /index.json; do
  printf '%s %s\n' "$(curl -s -o /dev/null -w '%{http_code}' "$H$p")" "$p"
done                                                     # all 200 (index.json: 404 before the first publish)
curl -s -o /dev/null -w '%{http_code}\n' "$H/no-such-page/"    # 404, not the home page
curl -s "$H/privacy/" | grep -c 'contact@betgaffer.com'        # > 0: the address is plain HTML
curl -s "$H/privacy/" | grep -c 'email-protection'             # 0: obfuscation is off
curl -sI "$H/" | grep -i '^content-security-policy'            # present
curl -sI "$H/" | grep -ci '^set-cookie'                        # 0
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://www.betgaffer.com/features/   # 301 → apex
curl -s "$H/api/waitlist"                                      # 200 {"places_left":…,"cap":500}
curl -s -o /dev/null -w '%{http_code}\n' https://<project>.pages.dev/api/waitlist   # 503
```

- [ ] Every line matches its comment.
- [ ] Join the waitlist once from a phone with your own address, find it in the D1 console
      (section 12), then delete it. That rehearses the data-subject runbook.
- [ ] Open the home page with JavaScript disabled: fixtures, picks and the contact address are
      all visible.

## 12. Operating

**Build budget.** Every push to `main` builds. The publisher pushes at most 7 times a day, about
210 builds a month of the Free plan's 500. Your own commits count too.

**A failed build** leaves the previous deploy live, so the site goes stale rather than wrong. Open
the build log: invalid or tampered data (a `picks_hash` that doesn't recompute, a listed day that is
missing, an unknown schema) is refused **on purpose**. Fix the data at its source and republish;
never edit `days/` or `index.json` by hand. `node site/verify.js` in a fresh clone shows which day
fails.

**Data-subject requests** (they arrive at contact@betgaffer.com). Reply within **30 days**; you may ask the person to
confirm from the address concerned. Each address is one row of `joins`, found by `email_hash`, the
SHA-256 of the address fully lower-cased:

```sh
node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1].trim().toLowerCase()).digest('hex'))" "Someone@Example.com"
```

Then Storage & databases → **D1** → `betgaffer-waitlist` → **Console**: `SELECT * FROM joins WHERE email_hash = '<hash>'`.
Ranks use row ids, so never renumber; delete rows only. Erasure of a member, in this order (sessions hold a foreign
key to joins, so they go first; the code rows go too, with any address still pending):
`DELETE FROM sessions WHERE join_id = (SELECT id FROM joins WHERE email_hash = ?)`,
`DELETE FROM signin_codes WHERE email_hash = ?`,
`UPDATE joins SET referred_by = NULL WHERE referred_by = (SELECT ref_code FROM joins WHERE email_hash = ?)`, then
`DELETE FROM joins WHERE email_hash = ?` (the third clears the link between the member and the friends they referred).
The referral link is HMAC(`WAITLIST_SECRET`, address): rotating the secret changes every shared link, so don't.

| Request | Action |
|---|---|
| Access / portability | Copy the value (`{"email":…,"ts":…}`) into the reply |
| Erasure, withdraw consent, objection, restriction | The four statements above; confirm by email |
| Rectification | `UPDATE joins SET email = ?, email_hash = ? WHERE email_hash = ?` (the new hash; `ref_code` stays tied to the old address, so the member keeps the link they have) |
| Under 18 | The four erasure statements above |

Deleting a row frees a founding place; the places line catches up within about 10 minutes.

**Retention sweep.** The privacy policy promises: kept until 12 months after full launch, and never
more than 24 months after joining.

- [ ] At launch: set a reminder for launch + 12 months; on that day `DELETE FROM sessions`, `DELETE FROM signin_codes`, then `DELETE FROM joins`.
- [ ] If launch is late, from 24 months after the waitlist opened: once a month, delete the `sessions` of members whose
      `ts` is more than 24 months old, then those `joins` rows.

**Accepted residual risks**

- After a D1 write failure, the "storage is down" flag is per data centre, so for a while an
  existing address can still get the normal answer in a data centre that hasn't seen a failure.
- Junk sign-ups can use up founding places. The places line is a count of stored addresses, not a
  promise; delete obvious junk if it matters.
- Free D1 allows 100,000 row writes a day. Past it the waitlist answers "temporarily unavailable" until 00:00 UTC.

**Cutover: streaks (D558).** When betgaffer.com becomes the app, the app serves the same public `/streaks/`,
`/streaks/<market>/` and `/streaks/<series>/<day>/` pages at the same paths, so posted links keep working. They are a named
exception to guests-zero-data, limited to the public tier (team, market, Last 10, run, our chance; no prices, edge,
picks or Why). The locked rows move from `/api/gate` to the app's own gate (free sign-up). This site's `/streaks/*`
pages and `/api/gate` retire with it.

**Cutover to the full platform (planned, nothing deployed).** The teaser's `/waitlist/` gets a 301 to the
landing's founding section anchor on the platform (R-420: there is no `/founding-member/` page, so the R-18 target is
dropped). 6c confirms the exact anchor id from WR2 at cutover; `/join/<code>` links shared before then should redirect to the
same place, with the `#r=` fragment preserved if the platform still reads it.

**Cutover: streaks (D558).** When betgaffer.com becomes the app, the app serves the same public `/streaks/`,
`/streaks/<market>/` and `/streaks/<series>/<day>/` pages at the same paths, so posted links keep working. They are a named
exception to guests-zero-data, limited to the public tier (team, market, Last 10, run, our chance; no prices, edge,
picks or Why). The locked rows move from `/api/gate` to the app's own gate (free sign-up). This site's `/streaks/*`
pages and `/api/gate` retire with it.

## 13. Operator decisions

Operator decisions are tracked privately.
