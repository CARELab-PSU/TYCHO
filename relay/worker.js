// TYCHO relay: a Cloudflare Worker that keeps the Penn State API key off the website.
// Paste this whole file into the Worker's code editor. Setup steps: relay/README.md
//
// NEVER write the key or the class password in this file. Add them in Cloudflare under
// Settings > Variables and Secrets, with the type "Secret":
//   PSU_API_KEY      the Penn State gateway key
//   CLASS_PASSWORD   the class password (12 or more characters)
// It also needs a D1 database bound as DB, which only stores usage counters.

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
  SESSION_DAILY_LIMIT: '100',       // one sign-in, per UTC day
  SESSION_MINUTE_LIMIT: '10',
  FAILED_LOGIN_LIMIT: '100',         // wrong passwords per network, per 15 minutes
  TOKEN_DAYS: '7'
};

const MAX_BODY_BYTES = 300000;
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
      const path = new URL(request.url).pathname;
      if (path === '/login') return reply(200, await login(request, env, cfg));
      if (path === '/chat') return reply(200, await chat(request, env, cfg));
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
  const { password } = await readJson(request);
  const now = Date.now();
  const network = await hmac(env, 'ip:' + (request.headers.get('CF-Connecting-IP') || 'unknown'));
  const windowMs = 15 * 60000;
  const failKey = `fail:${network}:${Math.floor(now / windowMs)}`;
  const failLimit = Number(cfg('FAILED_LOGIN_LIMIT'));

  // Every attempt is counted before the password is checked, so simultaneous guesses
  // cannot slip past the limit. A correct password gives its count back below.
  if (await count(env, failKey, now + windowMs) > failLimit) {
    throw new Refusal(429, 'Too many wrong passwords from this network. Try again in 15 minutes.');
  }
  // Compare fixed-length digests so timing reveals nothing about the password.
  const given = await hmac(env, 'pw:' + (typeof password === 'string' ? password.trim() : ''));
  const wanted = await hmac(env, 'pw:' + env.CLASS_PASSWORD.trim());
  if (!sameText(given, wanted)) {
    throw new Refusal(401, 'Incorrect password. Check the course Canvas page.');
  }

  await env.DB.prepare('UPDATE usage SET n = n - 1 WHERE id = ?').bind(failKey).run();
  await env.DB.prepare('DELETE FROM usage WHERE expires < ?').bind(now).run();
  const expires = now + Number(cfg('TOKEN_DAYS')) * 86400000;
  const payload = `${crypto.randomUUID()}.${expires}`;
  return { token: `${payload}.${await hmac(env, 'token:' + payload)}`, expires };
}

async function chat(request, env, cfg) {
  const session = await checkToken(request, env);
  const messages = cleanMessages(await readJson(request));

  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const dayEnd = now + 2 * 86400000;
  if (await count(env, `min:${session}:${Math.floor(now / 60000)}`, now + 120000) > Number(cfg('SESSION_MINUTE_LIMIT')))
    throw new Refusal(429, 'You are sending messages very quickly. Wait a minute and try again.');
  if (await count(env, `day:${session}:${day}`, dayEnd) > Number(cfg('SESSION_DAILY_LIMIT')))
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

// ── Helpers ──

async function readJson(request) {
  // Read in pieces and stop at the limit, so an oversized upload is never held in memory.
  const decoder = new TextDecoder();
  let raw = '', size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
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

async function checkToken(request, env) {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  const [id, expires, signature, extra] = token.split('.');
  const valid = signature && extra === undefined &&
    sameText(signature, await hmac(env, `token:${id}.${expires}`)) && Number(expires) > Date.now();
  if (!valid) throw new Refusal(401, 'Please enter the class password again.');
  return id;
}

// Signing uses the API key and the password together, so changing either one
// signs everybody out. The key cannot be worked out from a signature.
async function hmac(env, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(JSON.stringify([env.PSU_API_KEY, env.CLASS_PASSWORD])),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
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
