// The teaser's emails, through Resend's HTTP API (D273: Resend only): the sign-in code and the congratulatory email
// sent once an address joins. Plain text with a simple HTML twin: no images, no tracking pixels, no links but the
// site's own and the member's share links. RESEND_API_KEY is a Pages secret; MAIL_FROM a plain variable.
import { CLAIM_DAYS, DISCOUNT_PCT, PLAN_CREDITS_PCT, TOPUP_BONUS_PCT, WAITLIST_PLACES } from '../../site/lib/founding.js';

const SITE = 'https://betgaffer.com';
const FOOT = "BetGaffer, betgaffer.com. 18+. We're not a bookmaker.";
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const mailConfigured = (env) => typeof env.RESEND_API_KEY === 'string' && env.RESEND_API_KEY !== ''
  && typeof env.MAIL_FROM === 'string' && env.MAIL_FROM !== '';

/** The one HTML frame: a dark wordmark bar, a white card, a quiet footer. Inline styles only (email clients). */
function shell(preheader, body, why) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>BetGaffer</title></head>
<body style="margin:0;padding:0;background:#f2f5f3;">
<div style="display:none;max-height:0;overflow:hidden;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f5f3;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8e4;">
<tr><td style="background:#0b0f14;padding:18px 28px;font:800 22px/1 Arial,Helvetica,sans-serif;letter-spacing:-0.5px;color:#ffffff;">Bet<span style="color:#22c55e;">Gaffer</span></td></tr>
<tr><td style="padding:28px;font:16px/1.55 Arial,Helvetica,sans-serif;color:#1b2430;">${body}</td></tr>
</table>
<p style="max-width:560px;margin:16px auto 0;font:12px/1.5 Arial,Helvetica,sans-serif;color:#6b7785;">${esc(FOOT)}${why ? `<br>${esc(why)}` : ''}</p>
</td></tr></table>
</body></html>`;
}

async function send(env, { to, subject, text, html }, fetchFn = fetch) {
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, html }),
  });
  if (!res.ok) throw new Error(`mail: ${res.status}`);
}

/** The sign-in code email (Legal cleared 12-21). */
export function codeEmail(code) {
  const l2 = "It works once, for ten minutes. If you didn't ask for it, ignore this email: nobody can sign in without the code.";
  return {
    subject: 'Your BetGaffer sign-in code',
    text: `Your BetGaffer sign-in code is ${code}.\n\n${l2}\n\n${FOOT}\n`,
    html: shell(`Your code is ${code}`, `<p style="margin:0 0 14px;">Your BetGaffer sign-in code is</p>
<p style="margin:0 0 18px;font:700 34px/1.2 'Courier New',Courier,monospace;letter-spacing:10px;color:#0b0f14;background:#f2f5f3;border-radius:10px;padding:14px 18px;text-align:center;">${esc(code)}</p>
<p style="margin:0;color:#4a5563;">${esc(l2)}</p>`),
  };
}

/** The congratulatory email (operator 12-21: the operator approves its words before it ships). */
export function welcomeEmail({ place, link }) {
  const rule = `The first ${WAITLIST_PLACES} get a founding place, claimed with a paid subscription within ${CLAIM_DAYS} days of launch.`;
  // Legal 12-21: exactly the founding benefits the Pricing page shows (the Subscription Terms point there).
  const terms = `${SITE}/terms/#founding`;
  const perks = [
    [`${DISCOUNT_PCT}% off subscription payments while you stay subscribed. When it starts depends on how you got your place; see the `, 'Subscription Terms', terms],
    [`${PLAN_CREDITS_PCT}% more plan Credits on any paid plan (and the same increase in how many plan Credits you can hold)`],
    [`${TOPUP_BONUS_PCT}% extra on every Credit top-up`],
    // shortcut: the welcome-Credit figures mirror the live /pricing/ page by hand; move them to a shared constant if they change
    ["Bonus Credits once you've subscribed: 50, 150 or 600 depending on your plan"],
  ];
  const share = 'Friends who join with your link move you up the list, up to 20.';
  const wa = `https://wa.me/?text=${encodeURIComponent(`I'm on the BetGaffer founders list. Join with my link: ${link} (18+)`)}`;
  const why = "You're getting this email because you joined the founders list at betgaffer.com.";
  const text = [
    "Congratulations, you're on the founders list.",
    'Welcome to BetGaffer.',
    `You're number ${place}. ${rule}`,
    'What founding members get:',
    ...perks.map(([t, linkText, href]) => `- ${t}${linkText ? `${linkText} (${href}).` : ''}`),
    `Move up the list. ${share}`,
    `Your link: ${link}`,
    `See your place any time: ${SITE}/signin/`,
    "We'll email your invite when we launch.",
    FOOT,
    why,
  ].join('\n\n');
  const html = shell(`You're number ${place} on the founders list.`, `<h1 style="margin:0 0 6px;font:800 24px/1.25 Arial,Helvetica,sans-serif;color:#0b0f14;">Congratulations, you're on the founders list.</h1>
<p style="margin:0 0 18px;color:#4a5563;">Welcome to BetGaffer.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;background:#0b0f14;border-radius:12px;"><tr><td style="padding:18px 20px;">
<p style="margin:0;font:700 13px/1 Arial,Helvetica,sans-serif;letter-spacing:2px;text-transform:uppercase;color:#22c55e;">Your place</p>
<p style="margin:6px 0 8px;font:800 36px/1.1 Arial,Helvetica,sans-serif;color:#ffffff;">No. ${esc(place)}</p>
<p style="margin:0;font:14px/1.5 Arial,Helvetica,sans-serif;color:#c5ced8;">${esc(rule)}</p>
</td></tr></table>
<p style="margin:0 0 8px;font-weight:700;color:#0b0f14;">What founding members get</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">${perks.map(([t, linkText, href]) => `<tr><td valign="top" style="padding:4px 10px 4px 0;color:#16a34a;font-weight:700;">&#10003;</td><td style="padding:4px 0;">${esc(t)}${linkText ? `<a href="${esc(href)}" style="color:#16a34a;">${esc(linkText)}</a>.` : ''}</td></tr>`).join('')}</table>
<p style="margin:0 0 8px;font-weight:700;color:#0b0f14;">Move up the list</p>
<p style="margin:0 0 12px;color:#4a5563;">${esc(share)}</p>
<p style="margin:0 0 14px;padding:12px 14px;background:#f2f5f3;border-radius:10px;font:14px/1.4 'Courier New',Courier,monospace;word-break:break-all;"><a href="${esc(link)}" style="color:#0b0f14;text-decoration:none;">${esc(link)}</a></p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;"><tr><td style="border-radius:10px;background:#22c55e;"><a href="${esc(wa)}" style="display:inline-block;padding:12px 20px;font:700 15px/1 Arial,Helvetica,sans-serif;color:#0b0f14;text-decoration:none;">Share on WhatsApp</a></td></tr></table>
<p style="margin:0 0 6px;color:#4a5563;">See your place any time: <a href="${SITE}/signin/" style="color:#16a34a;font-weight:700;">sign in at betgaffer.com</a>.</p>
<p style="margin:0;color:#4a5563;">We'll email your invite when we launch.</p>`, why);
  return { subject: "Congratulations, you're on the BetGaffer founders list", text, html };
}

/** Sends the code; throws on any failure (the caller logs fixed text, never the address or the reply). */
export const sendCode = (env, to, code, fetchFn) => send(env, { to, ...codeEmail(code) }, fetchFn);

/** Sends the congratulatory email; throws on any failure. */
export const sendWelcome = (env, to, data, fetchFn) => send(env, { to, ...welcomeEmail(data) }, fetchFn);
