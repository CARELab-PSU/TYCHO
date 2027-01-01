# TYCHO relay

## The idea

A website like TYCHO cannot keep a secret. Everything on GitHub Pages is sent to each visitor's browser, so a key placed there, even through GitHub's own "secrets", can be read by any student.

The relay is a small program that sits between TYCHO and Penn State's AI gateway. It runs on Cloudflare, not in the browser:

```text
student's browser  --class password-->  relay (holds the key)  --key-->  Penn State gateway
```

- Students type their access ID and the class password. The relay checks both, and lets that browser tab in for up to 12 hours.
- Each course has its own list of allowed IDs. Taking someone off a list works at once.
- TYCHO sends each question with that pass. The relay adds the key and forwards only the question.
- The key never goes to the browser, to this repository or into an error message.

`worker.js` is the whole relay. There is no build step.

## What it does and does not protect

It protects the key itself, fixes the model and answer length, and limits use: 1,500 requests a day for the class, 300 a day and 30 a minute per person, and 100 failed sign-ins per network every 15 minutes.

It does not stop a student from giving away an ID along with the password, though everyone using that ID shares one daily limit. Someone who can sign in could send questions that skip TYCHO's teaching rules. The class daily limit bounds what that can cost. If the password leaks, change it: everyone is signed out at once.

The relay's database holds three things: counters, with IDs and network addresses scrambled; private course files; and, if you turn them on, session logs. A log has the chat, the date and a random session code, but no name, ID or network address. The allowed lists themselves are readable by anyone who can open your Cloudflare account, which is a reason to use random codes instead of Penn State IDs.

## Setup

Before you start, confirm with whoever issued the key that it may power an app for students.

1. Create a free account at [Cloudflare](https://dash.cloudflare.com/) and turn on two-factor sign-in, because this account will hold your key.
2. Create a D1 database (under **Storage & databases**) named `tycho-usage`. Leave it empty; the relay creates its own table.
3. Under **Workers & Pages**, create a Worker from the "Hello World" starter and name it `tycho-relay`. Choose **Edit code**, replace everything with the contents of `worker.js`, and deploy.
4. In the Worker's **Bindings**, add a D1 database binding with the variable name `DB`, pointing at `tycho-usage`.
5. In the Worker's **Settings > Variables and Secrets**, add these two, choosing the type **Secret** for both, then deploy:
   - `PSU_API_KEY`: your Penn State key
   - `CLASS_PASSWORD`: the class password, at least 12 characters. Do not reuse the old access code, because a weak fingerprint of it is public in this repository's history.
6. In the same place, add one list for each course, choosing the type **Text**: `ACCESS_AERSP450`, `ACCESS_SPCV` or `ACCESS_MCA`. Paste in the allowed IDs, separated by spaces, commas or new lines; a column copied from a spreadsheet works. Put your own ID in every list. Capital letters matter. A list can hold about 5 KB, or several hundred IDs.
7. To save session logs, add a **Secret** named `LOG_PASSWORD` with 16 or more characters. Keep it different from the other passwords and share it with nobody. If you added `LOG_URL` earlier, delete it, and turn off the old Power Automate flow: its address is public in this repository's history.
8. Open the [relay check page](https://carelab-psu.github.io/TYCHO/relay/check.html), enter the Worker's address (it ends in `.workers.dev`), your access ID and the class password, and press **Check**. It shows whether sign-in works and which model answered, while TYCHO stays closed.
9. Copy the Worker's address into `RELAY_URL` near the top of the script in `index.html`, with no slash at the end. Until you do this, TYCHO stays closed to everyone; this step reopens it with the new sign-in.

## Private course files

Books and notes that must not be public go into the same D1 database, and TYCHO gives them only to signed-in people on that course.

1. In the Worker's **Settings > Variables and Secrets**, add a **Secret** named `UPLOAD_PASSWORD` with 16 or more characters, then deploy. Keep it different from the class password and share it with nobody.
2. Open the [upload page](https://carelab-psu.github.io/TYCHO/relay/upload.html), choose the course file (its name ends in `-private.json`), enter the Worker's address and that password, and press **Upload**.

Uploading again replaces the earlier files of the courses in it, so choose a time when nobody is using TYCHO. Without `UPLOAD_PASSWORD`, nobody can upload. One course file can hold several courses: `{ "tycho_courses": { "aersp450": { "textbook_chunks.json": …, "course_scope.json": …, "question_bank.json": …, "figures.json": [ … ] }, "spcv": { … } } }`. `figures.json` is optional: a list of pictures (WebP, base64), described under `figures` in `textbook_chunks.json`, and only fetched when a reply shows one. Never commit a course file: this repository is public.

An R2 bucket bound as `FILES`, with files named like `spcv/question_bank.json`, also works, but Cloudflare asks you to go through a checkout to turn R2 on.

Enter the key and password only in Cloudflare. Never put them in a file, a commit or a chat.

## Session logs

TYCHO saves each message within a few seconds, so a closed tab loses little. Students see a notice about this before they start.

Open the [logs page](https://carelab-psu.github.io/TYCHO/relay/logs.html) and enter the Worker's address and `LOG_PASSWORD`. You can read each session by class, download a class as one JSON file, and then clear what you downloaded from Cloudflare. Clearing cannot be undone, so keep the file safe. Without `LOG_PASSWORD`, no logs are saved.

Students can type personal details even though they are asked not to, so treat the logs and downloads as private student work.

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
| `PERSON_DAILY_LIMIT` | `300` | Requests a day, per person |
| `PERSON_MINUTE_LIMIT` | `30` | Requests a minute, per person |
| `FAILED_LOGIN_LIMIT` | `100` | Failed sign-ins per network, per 15 minutes |
| `SIGN_IN_HOURS` | `12` | Longest a sign-in lasts; closing the tab ends it sooner |

Days reset at midnight UTC.

## Everyday tasks

- **Add or remove someone:** edit that course's `ACCESS_` list in Cloudflare and deploy.
- **Change the password:** edit `CLASS_PASSWORD` in Cloudflare and deploy. Nothing on GitHub changes.
- **Replace the key:** edit `PSU_API_KEY` the same way. Students will need to sign in again.
- **Turn it off quickly:** set `CLASS_DAILY_LIMIT` to `0`.
- **Something fails:** the Worker's **Logs** show the gateway's status code for each model. 401 means the key or `KEY_HEADER` is wrong; 404 means `GATEWAY_URL` or `MODEL` is wrong.

## Testing how TYCHO answers

`model-test.html` runs the published TYCHO page in the instructor's own browser with the relay switched on, sends a fixed set of practice messages, and shows results to copy. It works while TYCHO is closed to students and sends no session log. Run it after changing the model or the instructions in `SYSTEM_PROMPT`.
