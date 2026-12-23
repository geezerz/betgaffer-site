// The teaser's emails, through Resend's HTTP API (D273: Resend only): the sign-in code and the congratulatory email
// sent once an address joins. Plain text with a simple HTML twin: one static image (the same for everyone), no tracking pixels, no links but the
// site's own and the member's share links. RESEND_API_KEY is a Pages secret; MAIL_FROM a plain variable.
import { CLAIM_DAYS, DISCOUNT_PCT, PLAN_CREDITS_PCT, TOPUP_BONUS_PCT, TOTAL_PLACES, WAITLIST_PLACES, WELCOME_FIGURES } from '../../site/lib/founding.js';

const SITE = 'https://betgaffer.com';
const FOOT = "BetGaffer, betgaffer.com. 18+. We're not a bookmaker.";
// D691: one static animated image, the same file for every recipient (no per-person URL, so it can't track an open).
const FOUNDERS_GIF = `${SITE}/assets/img/founders-welcome-v2.gif`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const mailConfigured = (env) => typeof env.RESEND_API_KEY === 'string' && env.RESEND_API_KEY !== ''
  && typeof env.MAIL_FROM === 'string' && env.MAIL_FROM !== '';

/** The one HTML frame: a dark wordmark bar, a white card, a quiet footer. Inline styles only (email clients). */
function shell(preheader, body, why, unsub) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>BetGaffer</title></head>
<body style="margin:0;padding:0;background:#f2f5f3;">
<div style="display:none;max-height:0;overflow:hidden;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f5f3;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8e4;">
<tr><td style="background:#0b0f14;padding:18px 28px;font:800 22px/1 Arial,Helvetica,sans-serif;letter-spacing:-0.5px;color:#ffffff;">Bet<span style="color:#22c55e;">Gaffer</span></td></tr>
<tr><td style="padding:28px;font:16px/1.55 Arial,Helvetica,sans-serif;color:#1b2430;">${body}</td></tr>
</table>
<p style="max-width:560px;margin:16px auto 0;font:12px/1.5 Arial,Helvetica,sans-serif;color:#6b7785;">${esc(FOOT)}${why ? `<br>${esc(why)}` : ''}${unsub ? `<br><a href="${esc(unsub)}" style="color:#6b7785;">Stop these emails</a>` : ''}</p>
</td></tr></table>
</body></html>`;
}

async function send(env, { to, subject, text, html, headers }, fetchFn = fetch) {
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, html, headers }),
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
export function welcomeEmail({ place, link, unsub }) {
  // "What happens next" is the operator's own wording (12-22), kept short on purpose: the full rule is in the terms (#founding, CLAIM_RULE).
  // Past WAITLIST_PLACES the person is invited too but gets a place only if one comes free.
  const next = place <= WAITLIST_PLACES
    ? [`As Founding Member #${place} on the waitlist, your place is reserved until 11:59pm Lagos time on the ${CLAIM_DAYS}th day after launch.`,
      'When we launch, your place becomes yours when you subscribe, using the email you joined with and a verified phone number.']
    : [`You're #${place} on the list.`,
      `Founder places go to our first ${TOTAL_PLACES} paid members, and the first ${WAITLIST_PLACES} on the list are reserved.`,
      "We'll email you an invite at launch too.",
      `Any reserved place not claimed by 11:59 pm Lagos time on the ${CLAIM_DAYS}th day after launch goes to the earliest paying member without one.`];
  const hello = "You're one of the very first people to believe in BetGaffer, before anyone else did. That trust means the world to us, and you'll always hold a special place in our hearts. 💚";
  // Each line exists in the Subscription Terms (#founding, incl. the D695 founder lines) or on /pricing/; no promise lives only here.
  const shape = [
    "🚀 You're invited to try new features before everyone else and review them while they're built. We read every review.",
    '🗳️ Founder polls: from time to time we ask you to vote on choices about BetGaffer, and your vote carries extra weight.',
    '🎟️ When we hold BetGaffer events, you get extra access, such as early booking or members-only sessions.',
    "💬 You can join the Founders' WhatsApp community with our team, for your feedback and our news.",
    '⚡ Priority support from a person on our team, every day.',
  ];
  const perks = [
    `${DISCOUNT_PCT}% off your subscription payments while you stay subscribed`,
    `${PLAN_CREDITS_PCT}% more plan Credits on any paid plan`,
    `${TOPUP_BONUS_PCT}% extra on every Credit top-up`,
    `A one-off welcome gift of ${WELCOME_FIGURES} Credits, once the refund window on the payment that gives you your place has closed`,
  ];
  const pack = "On the Elite plan, a BetGaffer Founder pack comes to you once, after your place is active and the refund window on that payment has closed. We tell you what's in it and confirm your delivery address before we send it.";
  const share = 'Friends who join with your link move you up the list, up to 20.';
  const wa = `https://wa.me/?text=${encodeURIComponent(`I've joined the list for BetGaffer Founder Program (FP). Join with my link: ${link} (18+)`)}`;
  const why = "You're getting this email because you joined the list for BetGaffer Founder Program (FP) at betgaffer.com.";
  const bye = "We can't wait to build BetGaffer with you.";
  const text = [
    'Welcome to BetGaffer Founder Program (FP) 🎉',
    `Your place: #${place}`,
    'What happens next',
    next.join('\n'),
    hello,
    'What being in BetGaffer Founder Program means',
    "Once you've claimed your place, you're one of the few who help us build BetGaffer as we grow:",
    ...shape.map((t) => `- ${t}`),
    'And your FP benefits, while you stay subscribed:',
    ...perks.map((t) => `- ${t}`),
    `🎁 A Founder pack for Elite members. ${pack}`,
    `The full details are in the Subscription Terms (${SITE}/terms/) and the BetGaffer Founder Program terms: ${SITE}/terms/#founding`,
    `Bring your friends. ${share}`,
    `Your link: ${link}`,
    `See your place any time: ${SITE}/signin/`,
    `${bye}\nThe BetGaffer team 💚`,
    FOOT,
    why,
    `Stop these emails: ${unsub}`,
  ].join('\n\n');
  const h2 = (t) => `<p style="margin:0 0 8px;font-weight:700;color:#0b0f14;">${esc(t)}</p>`;
  // #1369: the place is a gold tag over the banner's corner, drawn in HTML (one image for everyone, so nothing per person to track).
  // Clients without negative margins (Outlook) show it just under the banner, still beside it.
  const html = shell(`You're #${place}, one of the first people to trust BetGaffer.`, `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;">
<tr><td><img src="${FOUNDERS_GIF}" width="504" height="180" alt="Welcome to BetGaffer Founder Program" style="display:block;width:100%;max-width:504px;height:auto;border:0;border-radius:14px;"></td></tr>
<tr><td align="right" style="padding:0 14px 0 0;"><span data-fp-tag style="display:inline-block;margin-top:-26px;padding:8px 16px;background:#FCD34D;background-image:linear-gradient(135deg,#FDE68A,#F59E0B);border:3px solid #ffffff;border-radius:14px;box-shadow:0 4px 14px rgba(11,15,20,0.28);font:900 28px/1 Arial,Helvetica,sans-serif;letter-spacing:-0.5px;color:#0b0f14;">#${esc(place)}</span></td></tr>
</table>
<h1 style="margin:0 0 10px;font:800 24px/1.25 Arial,Helvetica,sans-serif;color:#0b0f14;">Welcome to BetGaffer Founder Program (FP) 🎉</h1>
<p style="margin:0 0 20px;color:#4a5563;">${esc(hello)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;background:#0b0f14;border-radius:12px;"><tr><td style="padding:18px 20px;">
<p style="margin:0 0 8px;font:700 13px/1 Arial,Helvetica,sans-serif;letter-spacing:2px;text-transform:uppercase;color:#22c55e;">What happens next</p>
${next.map((t, i) => `<p style="margin:${i ? '8px' : '0'} 0 0;font:${i ? '' : '700 '}14px/1.5 Arial,Helvetica,sans-serif;color:${i ? '#c5ced8' : '#ffffff'};">${esc(t)}</p>`).join('\n')}
</td></tr></table>
${h2('What being in BetGaffer Founder Program means')}
<p style="margin:0 0 10px;color:#4a5563;">Once you've claimed your place, you're one of the few who help us build BetGaffer as we grow:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 18px;">${shape.map((t) => `<tr><td style="padding:4px 0;">${esc(t)}</td></tr>`).join('')}</table>
${h2('And your FP benefits, while you stay subscribed')}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 18px;">${perks.map((t) => `<tr><td valign="top" style="padding:4px 10px 4px 0;color:#16a34a;font-weight:700;">&#10003;</td><td style="padding:4px 0;">${esc(t)}</td></tr>`).join('')}</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;background:#fff8e1;border:1px solid #fcd34d;border-radius:12px;"><tr><td style="padding:16px 18px;">
<p style="margin:0 0 6px;font-weight:700;color:#0b0f14;">🎁 A Founder pack for Elite members</p>
<p style="margin:0;font-size:14px;color:#4a5563;">${esc(pack)}</p>
</td></tr></table>
<p style="margin:0 0 22px;color:#4a5563;font-size:14px;">The full details are in the <a href="${SITE}/terms/" style="color:#16a34a;">Subscription Terms</a> and the <a href="${SITE}/terms/#founding" style="color:#16a34a;">Founder Program terms</a>.</p>
${h2('Bring your friends 🤝')}
<p style="margin:0 0 12px;color:#4a5563;">${esc(share)}</p>
<p style="margin:0 0 14px;padding:12px 14px;background:#f2f5f3;border-radius:10px;font:14px/1.4 'Courier New',Courier,monospace;word-break:break-all;"><a href="${esc(link)}" style="color:#0b0f14;text-decoration:none;">${esc(link)}</a></p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;"><tr><td style="border-radius:10px;background:#22c55e;"><a href="${esc(wa)}" style="display:inline-block;padding:12px 20px;font:700 15px/1 Arial,Helvetica,sans-serif;color:#0b0f14;text-decoration:none;">Share on WhatsApp</a></td></tr></table>
<p style="margin:0 0 18px;color:#4a5563;">See your place any time: <a href="${SITE}/signin/" style="color:#16a34a;font-weight:700;">sign in at betgaffer.com</a>.</p>
<p style="margin:0;color:#1b2430;">${esc(bye)}<br><strong>The BetGaffer team 💚</strong></p>`, why, unsub);
  return { subject: 'Welcome to BetGaffer Founder Program (FP) 💚', text, html };
}

/** Sends the code; throws on any failure (the caller logs fixed text, never the address or the reply). */
export const sendCode = (env, to, code, fetchFn) => send(env, { to, ...codeEmail(code) }, fetchFn);

/** Sends the congratulatory email; throws on any failure. */
// RFC 8058 one-click (the Gmail/Yahoo bulk-sender rule): the mail app POSTs to the https URL. No mailto (Legal): nothing
// hand-handled that could miss the 2-day deadline.
export const sendWelcome = (env, to, data, fetchFn) => send(env, {
  to,
  ...welcomeEmail(data),
  headers: { 'List-Unsubscribe': `<${data.unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
}, fetchFn);
