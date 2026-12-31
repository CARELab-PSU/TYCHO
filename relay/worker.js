// TYCHO relay: a Cloudflare Worker that keeps the Penn State API key off the website.
// Paste this whole file into the Worker's code editor. Setup steps: relay/README.md
//
// NEVER write the key or the class password in this file. Add them in Cloudflare under
// Settings > Variables and Secrets, with the type "Secret":
//   PSU_API_KEY      the Penn State gateway key
//   CLASS_PASSWORD   the class password (12 or more characters)
// Add one allowed list per course as type "Text", named ACCESS_ plus the course id:
//   ACCESS_AERSP450  everyone who may use that course, separated by spaces, commas or lines
// Optional, for uploading private course files with relay/upload.html, also type "Secret":
//   UPLOAD_PASSWORD  16 or more characters, known only to the instructor
// To save session logs and read them with relay/logs.html, also type "Secret":
//   LOG_PASSWORD     16 or more characters, known only to the instructor
// It also needs a D1 database bound as DB, which stores usage counters, private course files
// and session logs. An R2 bucket bound as FILES, with names like spcv/question_bank.json, also works.

// Any of these can be overridden by a plain-text variable of the same name.
const DEFAULTS = {
  GATEWAY_URL: 'https://apim-n1ai-use2-b53a23b6a.azure-api.net/openai/v1/chat/completions',
  KEY_HEADER: 'api-key',
  MODEL: 'gpt-6-luna',
  // Backup, used when the main model fails. Set BACKUP_MODEL to "none" to turn it off.
  BACKUP_URL: 'https://apim-n1ai-use2-b53a23b6a.azure-api.net/anthropic/v1/messages',
  BACKUP_MODEL: 'claude-haiku-5-5',
  REASONING_EFFORT: 'low',          // "omit" leaves the parameter out
  MAX_OUTPUT_TOKENS: '4096',        // includes the model's hidden reasoning
  ALLOWED_ORIGINS: 'https://carelab-psu.github.io',
  CLASS_DAILY_LIMIT: '1500',        // all students together, per UTC day
  PERSON_DAILY_LIMIT: '300',        // one person, per UTC day
  PERSON_MINUTE_LIMIT: '30',
  FAILED_LOGIN_LIMIT: '100',         // failed sign-ins per network, per 15 minutes
  SIGN_IN_HOURS: '12'
};

const MAX_BODY_BYTES = 300000;
const MAX_LOG_BYTES = 1000000;      // one part of a log; D1 allows 2 MB a row
const FILES_PER_DAY = 1000;         // one person; opening a course takes about seven requests
const MAX_PIECE_CHARS = 600000;     // D1 allows 2 MB a row
const MAX_PIECES = 400;             // of one course file; each figure is a piece of figures.json
const COURSE_ID = /^[a-z0-9]{1,20}$/;
const FILE_NAME = /^[a-z_]{1,40}\.json$/;
const FILE_VERSION = /^[a-z0-9]{8,40}$/;
const LOG_PARTS_PER_DAY = 3000;     // one person; a message and its reply take one or two parts
const SESSION_ID = /^[A-Za-z0-9-]{8,60}$/;
const MAX_MESSAGES = 40;
const enc = new TextEncoder();

class Refusal extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export default {
  async fetch(request, env) {
    const cfg = name => String(env[name] ?? DEFAULTS[name]);
    const origin = request.headers.get('Origin') || '';
    const allowed = cfg('ALLOWED_ORIGINS').split(',').map(s => s.trim()).includes(origin);
    const headers = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Origin'
    };
    if (allowed) headers['Access-Control-Allow-Origin'] = origin;
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });

    try {
      if (!allowed) throw new Refusal(403, 'This relay only serves the TYCHO site.');
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: {
          ...headers,
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Max-Age': '86400'
        } });
      }
      if (request.method !== 'POST') throw new Refusal(405, 'Method not allowed.');
      if (!env.PSU_API_KEY || !env.DB || (env.CLASS_PASSWORD || '').length < 12) {
        console.error('Setup incomplete: check PSU_API_KEY, DB and CLASS_PASSWORD (12+ characters).');
        throw new Refusal(503, 'TYCHO is not set up yet. Please tell your instructor.');
      }
      if (!(await accessList(env)).size) {
        console.error('Setup incomplete: add at least one ACCESS_ list, such as ACCESS_AERSP450.');
        throw new Refusal(503, 'TYCHO is not set up yet. Please tell your instructor.');
      }
      const path = new URL(request.url).pathname;
      if (path === '/login') return reply(200, await login(request, env, cfg));
      if (path === '/chat') return reply(200, await chat(request, env, cfg));
      if (path === '/file') return new Response(await courseFile(request, env), { headers });
      if (path === '/upload') return reply(200, await uploadPiece(request, env));
      if (path === '/log') return reply(200, await saveLog(request, env));
      if (path === '/logs') return reply(200, await readLogs(request, env));
      throw new Refusal(404, 'Not found.');
    } catch (err) {
      if (err instanceof Refusal) return reply(err.status, { error: { message: err.message } });
      // Details go to the owner's Cloudflare log only, never to the student.
      console.error('Relay error:', err && err.message);
      return reply(500, { error: { message: 'The TYCHO relay had a problem. Please try again.' } });
    }
  }
};

// ── Routes ──

async function login(request, env, cfg) {
  const { id, password } = await readJson(request);
  const now = Date.now();
  const network = await hmac(env, 'ip:' + (request.headers.get('CF-Connecting-IP') || 'unknown'));
  const windowMs = 15 * 60000;
  const failKey = `fail:${network}:${Math.floor(now / windowMs)}`;
  const failLimit = Number(cfg('FAILED_LOGIN_LIMIT'));

  // Every attempt is counted before the password is checked, so simultaneous guesses
  // cannot slip past the limit. A correct password gives its count back below.
  if (await count(env, failKey, now + windowMs) > failLimit) {
    throw new Refusal(429, 'Too many failed sign-ins from this network. Try again in 15 minutes.');
  }
  // Compare fixed-length digests so timing reveals nothing about the password.
  const given = await hmac(env, 'pw:' + (typeof password === 'string' ? password.trim() : ''));
  const wanted = await hmac(env, 'pw:' + env.CLASS_PASSWORD.trim());
  const person = await personKey(env, typeof id === 'string' ? id.trim() : '');
  const courses = (await accessList(env)).get(person);
  // One message for both, so nobody can test which IDs are on a list.
  if (!sameText(given, wanted) || !courses) {
    throw new Refusal(401, 'That ID and password were not accepted. Capital letters matter.');
  }

  await env.DB.prepare('UPDATE usage SET n = n - 1 WHERE id = ?').bind(failKey).run();
  await env.DB.prepare('DELETE FROM usage WHERE expires < ?').bind(now).run();
  const expires = now + Number(cfg('SIGN_IN_HOURS')) * 3600000;
  const payload = `${person}.${expires}`;
  return { token: `${payload}.${await hmac(env, 'token:' + payload)}`, expires, courses };
}

async function chat(request, env, cfg) {
  const { person, data } = await openCourse(request, env);
  const messages = cleanMessages(data);

  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const dayEnd = now + 2 * 86400000;
  if (await count(env, `min:${person}:${Math.floor(now / 60000)}`, now + 120000) > Number(cfg('PERSON_MINUTE_LIMIT')))
    throw new Refusal(429, 'You are sending messages very quickly. Wait a minute and try again.');
  if (await count(env, `day:${person}:${day}`, dayEnd) > Number(cfg('PERSON_DAILY_LIMIT')))
    throw new Refusal(429, 'You have reached today’s TYCHO limit. It resets tomorrow.');
  if (await count(env, `class:${day}`, dayEnd) > Number(cfg('CLASS_DAILY_LIMIT')))
    throw new Refusal(429, 'The class has reached today’s TYCHO limit. It resets tomorrow.');

  let answer = await askMain(messages, env, cfg);
  if (!answer.text && answer.status !== 400 && cfg('BACKUP_MODEL') !== 'none') {
    answer = await askBackup(messages, env, cfg);
  }
  if (!answer.text) {
    if (answer.status === 429) throw new Refusal(429, 'The Penn State AI service is busy. Wait a minute and try again.');
    if (answer.status === 400) throw new Refusal(400, 'The Penn State AI service would not answer that message. Try rephrasing it.');
    if (answer.status === 0) throw new Refusal(504, 'The Penn State AI service did not answer. Please try again.');
    if (answer.status === 200) throw new Refusal(502, 'The model returned an empty answer. Please try again.');
    throw new Refusal(502, 'The Penn State AI service returned an error. Please tell your instructor.');
  }
  return { model: answer.model, choices: [{ message: { role: 'assistant', content: answer.text } }] };
}

// Only the messages come from the student. Model, address and output size are fixed here.

async function askMain(messages, env, cfg) {
  const body = { model: cfg('MODEL'), messages, max_completion_tokens: Number(cfg('MAX_OUTPUT_TOKENS')) };
  if (cfg('REASONING_EFFORT') !== 'omit') body.reasoning_effort = cfg('REASONING_EFFORT');
  return callGateway(cfg('GATEWAY_URL'), { [cfg('KEY_HEADER')]: env.PSU_API_KEY }, body,
    data => data?.choices?.[0]?.message?.content, 30000);
}

async function askBackup(messages, env, cfg) {
  // Claude's format keeps the instructions apart and starts with a student message.
  const talk = messages.filter(m => m.role !== 'system' && m.content.trim());
  while (talk.length && talk[0].role !== 'user') talk.shift();
  if (!talk.length) return { status: 400 };
  const body = {
    model: cfg('BACKUP_MODEL'),
    system: messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n') || undefined,
    messages: talk,
    max_tokens: Number(cfg('MAX_OUTPUT_TOKENS'))
  };
  const keyHeaders = {
    'x-api-key': env.PSU_API_KEY,
    'Authorization': `Bearer ${env.PSU_API_KEY}`,
    'anthropic-version': '2023-06-01'
  };
  return callGateway(cfg('BACKUP_URL'), keyHeaders, body,
    data => data?.content?.filter(part => part.type === 'text').map(part => part.text).join(''), 45000);
}

async function callGateway(url, keyHeaders, body, readText, timeoutMs) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'manual',   // never carry the key to another address
      headers: { 'Content-Type': 'application/json', ...keyHeaders },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    // Only the status is logged: an error body could echo a student's message.
    if (!res.ok) {
      console.error(`Gateway status for ${body.model}:`, res.status);
      return { status: res.status };
    }
    const text = readText(await res.json());
    if (!text) console.error(`Empty answer from ${body.model}`);
    return { status: res.status, text, model: body.model };
  } catch (err) {
    console.error(`Gateway unreachable for ${body.model}:`, err && err.name);
    return { status: 0 };
  }
}

// Course files that must not be public, given only to people on that course's list.
async function courseFile(request, env) {
  const { person, data } = await openCourse(request, env);
  if (!FILE_NAME.test(data.name)) throw new Refusal(400, 'The request was not understood.');
  const now = Date.now();
  if (await count(env, `file:${person}:${new Date(now).toISOString().slice(0, 10)}`, now + 2 * 86400000) > FILES_PER_DAY)
    throw new Refusal(429, 'You have opened TYCHO too many times today. Try again tomorrow.');
  const missing = () => new Refusal(404, 'This course file is not available yet.');
  // Pieces are fetched one by one, still compressed, because a free Worker gets very little computing time.
  if (data.piece !== undefined) {
    if (!FILE_VERSION.test(data.version) || !Number.isInteger(data.piece)) throw new Refusal(400, 'The request was not understood.');
    const row = await env.DB.prepare('SELECT data FROM course_pieces WHERE course = ? AND name = ? AND version = ? AND piece = ?')
      .bind(data.course, data.name, data.version, data.piece).first();
    if (!row) throw missing();
    return row.data;
  }
  const current = await env.DB.prepare('SELECT version, pieces FROM course_files WHERE course = ? AND name = ?')
    .bind(data.course, data.name).first();
  if (current) return JSON.stringify({ version: current.version, pieces: current.pieces });
  const file = env.FILES && await env.FILES.get(`${data.course}/${data.name}`);
  if (!file) throw missing();
  return file.body;
}

// Takes one piece of a course file from the instructor's upload page. The new file replaces the
// old one only when every piece is here, so nobody is ever given half a file.
async function uploadPiece(request, env) {
  const { course, name, version, piece, pieces, data } =
    await openInstructor(request, env, 'UPLOAD_PASSWORD', MAX_PIECE_CHARS + 2000);

  const ok = COURSE_ID.test(course) && FILE_NAME.test(name) && FILE_VERSION.test(version) &&
    Number.isInteger(pieces) && pieces >= 1 && pieces <= MAX_PIECES && Number.isInteger(piece) && piece >= 0 && piece < pieces &&
    typeof data === 'string' && data.length > 0 && data.length <= MAX_PIECE_CHARS;
  if (!ok) throw new Refusal(400, 'The upload was not understood.');
  await env.DB.prepare('INSERT OR REPLACE INTO course_pieces (course, name, version, piece, data) VALUES (?, ?, ?, ?, ?)')
    .bind(course, name, version, piece, data).run();
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM course_pieces WHERE course = ? AND name = ? AND version = ?')
    .bind(course, name, version).first();
  if (n < pieces) return { complete: false };
  await env.DB.batch([
    env.DB.prepare('INSERT OR REPLACE INTO course_files (course, name, version, pieces) VALUES (?, ?, ?, ?)').bind(course, name, version, pieces),
    env.DB.prepare('DELETE FROM course_pieces WHERE course = ? AND name = ? AND version <> ?').bind(course, name, version)
  ]);
  return { complete: true };
}

// Saves one part of a session log. The page sends a part after each exchange, so little is lost
// when a tab closes. Nothing saved says who sent it: a log has only its own random session code.
// The pass travels in the body because a closing page cannot send headers reliably.
async function saveLog(request, env) {
  const { token, session, course, part, events } = await readJson(request, MAX_LOG_BYTES);
  const { person, courses } = await checkToken(typeof token === 'string' ? token : '', env);
  if (!courses.includes(course)) throw new Refusal(403, 'You are not on the list for this course.');
  const ok = typeof session === 'string' && SESSION_ID.test(session) && Number.isInteger(part) && part >= 0 &&
    Array.isArray(events) && events.length > 0;
  if (!ok) throw new Refusal(400, 'The request was not understood.');
  if (!env.LOG_PASSWORD) throw new Refusal(403, 'Log collection is off.');
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  if (await count(env, `log:${person}:${day}`, now + 2 * 86400000) > LOG_PARTS_PER_DAY) throw new Refusal(429, 'Too many logs today.');
  const messages = events.filter(event => event?.type === 'chat_message_sent').length;
  // A part that is sent twice is kept once.
  await env.DB.prepare('INSERT OR IGNORE INTO session_logs (session, part, course, day, messages, events) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(session, part, course, day, messages, JSON.stringify(events)).run();
  return { saved: true };
}

// Lets the instructor list, read and clear the saved logs from relay/logs.html.
async function readLogs(request, env) {
  const data = await openInstructor(request, env, 'LOG_PASSWORD');
  if (data.action === 'list') {
    const { results } = await env.DB.prepare(
      'SELECT session, course, MIN(day) AS day, COUNT(*) AS parts, SUM(messages) AS messages FROM session_logs GROUP BY session, course ORDER BY day DESC, session LIMIT 5000'
    ).all();
    return { sessions: results };
  }
  if (data.action === 'read' && typeof data.session === 'string') {
    const { results } = await env.DB.prepare('SELECT part, events FROM session_logs WHERE session = ? ORDER BY part').bind(data.session).all();
    return { parts: results };
  }
  // Deletes only the parts named, so anything that arrived after the download stays.
  if (data.action === 'clear' && Array.isArray(data.sessions) && data.sessions.length > 0 && data.sessions.length <= 20 &&
      data.sessions.every(item => typeof item?.session === 'string' && Array.isArray(item.parts) && item.parts.every(Number.isInteger))) {
    const done = await env.DB.batch(data.sessions.map(item =>
      env.DB.prepare('DELETE FROM session_logs WHERE session = ? AND part IN (SELECT value FROM json_each(?))').bind(item.session, JSON.stringify(item.parts))));
    return { cleared: done.length };
  }
  throw new Refusal(400, 'The request was not understood.');
}

// ── Helpers ──

// Reads a request from one of the instructor's own pages, which carry a password of their own.
// The secret's name is safe to show: it only tells the instructor what to add in Cloudflare.
async function openInstructor(request, env, secret, maxBytes) {
  const wanted = (env[secret] || '').trim();
  if (wanted.length < 16) throw new Refusal(503, `This is off. Add ${secret}, with 16 or more characters, in Cloudflare.`);
  const now = Date.now();
  const windowMs = 15 * 60000;
  const network = await hmac(env, 'ip:' + (request.headers.get('CF-Connecting-IP') || 'unknown'));
  const failKey = `fail-${secret}:${network}:${Math.floor(now / windowMs)}`;
  // Counted before the password is checked, as in login. A correct password gives its count back.
  if (await count(env, failKey, now + windowMs) > 20) throw new Refusal(429, 'Too many failed tries from this network. Try again in 15 minutes.');
  const data = await readJson(request, maxBytes);
  const given = await hmac(env, `${secret}:` + (typeof data.password === 'string' ? data.password.trim() : ''));
  if (!sameText(given, await hmac(env, `${secret}:` + wanted))) throw new Refusal(401, 'That password was not accepted.');
  await env.DB.prepare('UPDATE usage SET n = n - 1 WHERE id = ?').bind(failKey).run();
  return data;
}

// Who may use what, as scrambled person -> course ids. Built once per list version.
let accessCache = { source: '', map: new Map() };
async function accessList(env) {
  const lists = Object.keys(env).filter(k => k.startsWith('ACCESS_') && typeof env[k] === 'string').sort();
  const source = JSON.stringify([env.PSU_API_KEY, env.CLASS_PASSWORD, ...lists.map(k => [k, env[k]])]);
  if (accessCache.source === source) return accessCache.map;
  const map = new Map();
  for (const name of lists) {
    const course = name.slice('ACCESS_'.length).toLowerCase();
    for (const id of new Set(env[name].split(/[\s,;]+/).filter(Boolean))) {
      const person = await personKey(env, id);
      map.set(person, [...(map.get(person) || []), course]);
    }
  }
  accessCache = { source, map };
  return map;
}

// The relay's database and the browser only ever hold this scrambled form of an ID.
function personKey(env, id) { return hmac(env, 'person:' + id); }


async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  // Read in pieces and stop at the limit, so an oversized upload is never held in memory.
  const decoder = new TextDecoder();
  let raw = '', size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Refusal(413, 'That message is too long.');
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
  }
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') return data;
  } catch (e) { /* fall through */ }
  throw new Refusal(400, 'The request was not understood.');
}

function cleanMessages(data) {
  const list = data.messages;
  const ok = Array.isArray(list) && list.length > 0 && list.length <= MAX_MESSAGES && list.every(m =>
    m && ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string');
  if (!ok) throw new Refusal(400, 'The request was not understood.');
  return list.map(m => ({ role: m.role, content: m.content }));
}

// Signed in, and on the list for the course the request names.
async function openCourse(request, env) {
  const { person, courses } = await checkToken((request.headers.get('Authorization') || '').replace(/^Bearer /, ''), env);
  const data = await readJson(request);
  if (!courses.includes(data.course)) throw new Refusal(403, 'You are not on the list for this course. Please ask your instructor.');
  return { person, data };
}

// The list is checked on every request, so taking someone off it works at once.
async function checkToken(token, env) {
  const [person, expires, signature, extra] = token.split('.');
  const valid = signature && extra === undefined &&
    sameText(signature, await hmac(env, `token:${person}.${expires}`)) && Number(expires) > Date.now();
  const courses = valid && (await accessList(env)).get(person);
  if (!courses) throw new Refusal(401, 'Please sign in again.');
  return { person, courses };
}

// Signing uses the API key and the password together, so changing either one
// signs everybody out. The key cannot be worked out from a signature.
let signer = { source: '', key: null };
async function hmac(env, text) {
  const source = JSON.stringify([env.PSU_API_KEY, env.CLASS_PASSWORD]);
  if (signer.source !== source) {
    signer = { source, key: await crypto.subtle.importKey('raw', enc.encode(source),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) };
  }
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', signer.key, enc.encode(text)));
  return [...sig].map(b => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

let tableReady = false;
async function ensureTable(env) {
  if (tableReady) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS usage (id TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL)').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS course_files (course TEXT, name TEXT, version TEXT NOT NULL, pieces INTEGER NOT NULL, PRIMARY KEY (course, name))').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS course_pieces (course TEXT, name TEXT, version TEXT, piece INTEGER, data TEXT NOT NULL, PRIMARY KEY (course, name, version, piece))').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS session_logs (session TEXT, part INTEGER, course TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL, events TEXT NOT NULL, PRIMARY KEY (session, part))').run();
  tableReady = true;
}

// Adds one and returns the new total in a single step, so simultaneous requests cannot slip past a limit.
async function count(env, id, expires) {
  await ensureTable(env);
  const row = await env.DB.prepare(
    'INSERT INTO usage (id, n, expires) VALUES (?, 1, ?) ON CONFLICT (id) DO UPDATE SET n = n + 1 RETURNING n'
  ).bind(id, expires).first();
  return row.n;
}
