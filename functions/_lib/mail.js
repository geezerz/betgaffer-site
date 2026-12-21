// The sign-in code email, through Resend's HTTP API (D273: Resend only). Plain text with a simple HTML twin: no
// images, no tracking, no links but the site. RESEND_API_KEY is a Pages secret; MAIL_FROM a plain variable.

const SUBJECT = 'Your BetGaffer sign-in code';
const lines = (code) => [
  `Your BetGaffer sign-in code is ${code}.`,
  "It works once, for ten minutes. If you didn't ask for it, ignore this email: nobody can sign in without the code.",
  "BetGaffer, betgaffer.com. 18+. We're not a bookmaker.",
];

export const mailConfigured = (env) => typeof env.RESEND_API_KEY === 'string' && env.RESEND_API_KEY !== ''
  && typeof env.MAIL_FROM === 'string' && env.MAIL_FROM !== '';

/** Sends the code; throws on any failure (the caller logs fixed text, never the address or the reply). */
export async function sendCode(env, to, code, fetchFn = fetch) {
  const [l1, l2, l3] = lines(code);
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [to],
      subject: SUBJECT,
      text: `${l1}\n\n${l2}\n\n${l3}\n`,
      html: `<p>Your BetGaffer sign-in code is <strong>${code}</strong>.</p><p>${l2.replace("didn't", 'didn&#39;t')}</p><p>${l3.replace("We're", 'We&#39;re')}</p>`,
    }),
  });
  if (!res.ok) throw new Error(`mail: ${res.status}`);
}
