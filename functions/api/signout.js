// POST /api/signout {everywhere?}: ends this session, or with everywhere=yes every session of the member. The
// founders-list cookies stay: signing out does not take anyone off the list. Origin-checked (CSRF, with SameSite).
import { overLimit } from '../_lib/waitlist-core.js';
import { liveSession, clearCookie } from '../_lib/signin-core.js';
import { readFields, configured, onHost, json, MESSAGES } from './waitlist.js';

const IP_LIMIT = 60;

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!configured(env) || !onHost(request, env)) return json(503, { ok: false, message: MESSAGES.down });
  const read = await readFields(request);
  if (read.error) return json(read.error.status, { ok: false, message: read.error.message });
  if (await overLimit(context, env.WAITLIST_SECRET, 'so', IP_LIMIT)) return json(429, { ok: false, message: MESSAGES.slow });
  const db = env.DB;
  const now = Math.floor(Date.now() / 1000);
  try {
    const s = await liveSession(db, request, now);
    if (s) {
      const all = read.fields.everywhere === 'yes';
      await db.prepare(`UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL AND ${all ? 'join_id' : 'id_hash'} = ?`)
        .bind(now, all ? s.join_id : s.id_hash).run();
    }
  } catch {
    console.error('signin: storage error on signout');
    return json(503, { ok: false, message: MESSAGES.down });
  }
  const res = json(200, { ok: true });
  res.headers.append('Set-Cookie', clearCookie());
  return res;
}
