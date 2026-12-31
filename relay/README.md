# TYCHO relay

## The idea

A website like TYCHO cannot keep a secret. Everything on GitHub Pages is sent to each visitor's browser, so a key placed there, even through GitHub's own "secrets", can be read by any student.

The relay is a small program that sits between TYCHO and Penn State's AI gateway. It runs on Cloudflare, not in the browser:

```text
student's browser  --class password-->  relay (holds the key)  --key-->  Penn State gateway
```

- Students type the class password once. The relay checks it and gives their browser a 7-day pass.
- TYCHO sends each question with that pass. The relay adds the key and forwards only the question.
- The key never goes to the browser, to this repository or into an error message.

`worker.js` is the whole relay. There is no build step.

## What it does and does not protect

It protects the key itself, fixes the model and answer length, and limits use: 1,500 requests a day for the class, 300 a day and 30 a minute per sign-in, and 100 wrong passwords per network every 15 minutes.

It does not stop students from sharing the password, and someone who has it could send questions that skip TYCHO's teaching rules. The class daily limit bounds what that can cost. If the password leaks, change it: every pass stops working at once.

The relay saves no questions or answers. Its database holds only counters, with network addresses scrambled.

## Setup

Before you start, confirm with whoever issued the key that it may power an app for students.

1. Create a free account at [Cloudflare](https://dash.cloudflare.com/) and turn on two-factor sign-in, because this account will hold your key.
2. Create a D1 database (under **Storage & databases**) named `tycho-usage`. Leave it empty; the relay creates its own table.
3. Under **Workers & Pages**, create a Worker from the "Hello World" starter and name it `tycho-relay`. Choose **Edit code**, replace everything with the contents of `worker.js`, and deploy.
4. In the Worker's **Bindings**, add a D1 database binding with the variable name `DB`, pointing at `tycho-usage`.
5. In the Worker's **Settings > Variables and Secrets**, add these two, choosing the type **Secret** for both, then deploy:
   - `PSU_API_KEY`: your Penn State key
   - `CLASS_PASSWORD`: the class password, at least 12 characters. Do not reuse the old access code, because a weak fingerprint of it is public in this repository's history.
6. Open the [relay check page](https://carelab-psu.github.io/TYCHO/relay/check.html), enter the Worker's address (it ends in `.workers.dev`) and the class password, and press **Check**. It shows whether sign-in works and which model answered, while TYCHO stays closed.
7. Copy the Worker's address into `RELAY_URL` near the top of the script in `index.html`, with no slash at the end. Until you do this, TYCHO stays closed to everyone; this step reopens it with the new class password.

Enter the key and password only in Cloudflare. Never put them in a file, a commit or a chat.

## Settings you can change

Add any of these as a plain **Text** variable to override the default in `worker.js`:

| Name | Default | Purpose |
|---|---|---|
| `GATEWAY_URL` | `…azure-api.net/openai/v1/chat/completions` | Full request address |
| `KEY_HEADER` | `api-key` | Header that carries the key |
| `MODEL` | `gpt-6-luna` | Main model or deployment name |
| `BACKUP_MODEL` | `claude-haiku-5-5` | Answers when the main model fails; `none` turns it off |
| `BACKUP_URL` | `…azure-api.net/anthropic/v1/messages` | Request address for the backup |
| `REASONING_EFFORT` | `low` | `omit` for models that do not reason |
| `MAX_OUTPUT_TOKENS` | `4096` | Longest answer, including hidden reasoning |
| `ALLOWED_ORIGINS` | `https://carelab-psu.github.io` | Sites allowed to call the relay, comma-separated |
| `CLASS_DAILY_LIMIT` | `1500` | Requests a day, whole class |
| `SESSION_DAILY_LIMIT` | `300` | Requests a day, per sign-in |
| `SESSION_MINUTE_LIMIT` | `30` | Requests a minute, per sign-in |
| `FAILED_LOGIN_LIMIT` | `100` | Wrong passwords per network, per 15 minutes |
| `TOKEN_DAYS` | `7` | How long a sign-in lasts |

Days reset at midnight UTC.

## Everyday tasks

- **Change the password:** edit `CLASS_PASSWORD` in Cloudflare and deploy. Nothing on GitHub changes.
- **Replace the key:** edit `PSU_API_KEY` the same way. Students will need to enter the password again.
- **Turn it off quickly:** set `CLASS_DAILY_LIMIT` to `0`.
- **Something fails:** the Worker's **Logs** show the gateway's status code for each model. 401 means the key or `KEY_HEADER` is wrong; 404 means `GATEWAY_URL` or `MODEL` is wrong.

## Testing how TYCHO answers

`model-test.html` runs the published TYCHO page in the instructor's own browser with the relay switched on, sends a fixed set of practice messages, and shows results to copy. It works while TYCHO is closed to students and sends no session log. Run it after changing the model or the instructions in `SYSTEM_PROMPT`.
