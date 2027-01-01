# TYCHO — AI Teaching Assistant for Aerospace Courses

**TYCHO** is an AI-supported teaching assistant for Professor Roshan T. Eapen's aerospace courses at Penn State: Orbit and Attitude Dynamics (AERSP 450), Signals and Vision for Aerospace, and Modern Computational Astrodynamics. It is named after Tycho Brahe, whose precise observations helped make Kepler's laws possible.

TYCHO is designed to help students reason through the material, not replace their own work. It gives guided hints, checks numbers, explains concepts, and creates study materials grounded in each course's own books.

> **AI notice:** TYCHO can be wrong. Verify equations, assumptions, citations, and conclusions with the course materials and instructor guidance.

## Quick Start

1. Open the TYCHO link posted on Canvas.
2. Sign in with your access ID and the class password from your instructor.
3. If you have more than one course, pick it from the title at the top.
4. Choose a learning mode.
5. Ask a question, paste a problem, or open **Study**.

There is no account to create and nothing else to set up. TYCHO opens to students when the instructor turns it on; until then the sign-in page says that it is closed.

## Learning Modes

| Mode | What TYCHO does |
|---|---|
| **Guided Hints** | Names the principle or equation you need, then helps you apply it one step at a time. |
| **Conceptual Only** | Explains the idea fully, with its equations, without completing a numerical solution. |

TYCHO is designed not to provide final answers to graded problems or complete worked solutions. No AI system can enforce this perfectly, so students remain responsible for using it in accordance with course and university policies.

## Study Tools

Open the **Study** tab to use:

- **Curated flashcards** and **curated quizzes:** prepared questions based on the course books.
- **Generate fresh cards** and **Generate a fresh quiz:** new questions written by the AI from the course books.
- **Study Guide:** a compact guide built from the matching sections.
- **Review missed:** the flashcards you marked **Missed it**.

Generated study materials can contain mistakes. Treat them as practice aids, not authoritative course notes.

## Course and Textbook Scope

TYCHO answers from the books supplied for each course; see [Courses](#courses).

The syllabus is used as a **soft relevance guide**, not an exhaustive list. TYCHO may help with a topic found in the course books even when the syllabus does not name it.

Being supported by a textbook does **not** mean a topic will appear on an exam. Use the syllabus, Canvas announcements, and instructor guidance to determine assessment priorities.

For content questions, TYCHO is intended to remain within the course's books. If it cannot find reliable support there, it should say so rather than filling the gap with unrelated outside material.

Section numbers in a reply are checked against the sections retrieved for that reply, and any other section number is removed. When a student names a textbook problem ("Problem 7.3"), TYCHO looks up its printed statement. A few statements are missing from the textbook file, and TYCHO then asks the student to paste the problem.

When a reply names a figure from Professor Eapen's book, TYCHO shows the picture below the reply; press it to enlarge it. Students can also ask for one, such as "show me Figure 1.6". TYCHO itself knows only the captions. Figures of the published textbooks are not shown.

Short answers and follow-ups in a conversation are never turned away. Only an opening message that matches nothing in the textbooks gets a local "off-topic" reply.

When a student states a numerical result, the page first sends a separate AI request that sets up the calculation, works it out itself, and compares the numbers in code. TYCHO is told the outcome before it writes. A checked reply uses at least two AI requests instead of one, which counts toward the relay's limits.

If the AI service has a short fault, TYCHO tries again by itself. If that fails too, the message stays in the box with a **Try again** button.

## Sessions, Saved Review, and Experience Logs

Use the **Session** menu to:

- **Resume a session:** import a TYCHO JSON experience log or Markdown transcript.
- **Save transcript (.md):** download a readable copy of the conversation.
- **Experience log (.json):** download conversation, mode, retrieval, flashcard, quiz, saved-review, and study-generation activity.

The JSON format restores the most information, including available continuity notes, learning mode, and curated cards saved for review. A Markdown transcript primarily restores the visible conversation.

TYCHO keeps recent conversation turns in active context and creates compact continuity notes for older material. To continue work in a later browser session, download a session file before closing TYCHO and import it next time.

## Privacy

- Students sign in with an access ID and the class password. A sign-in lasts for one browser tab, at most 12 hours.
- Messages and textbook excerpts travel through the course's Cloudflare relay to Penn State's AI service. The relay does not save them.
- After a student acknowledges the data-collection notice, TYCHO saves the session as it happens in a private database that the instructor runs on Cloudflare, without the student's name or access ID. The log holds the conversation, the learning modes and tools used, quiz and flashcard activity, the date and a random session code. The instructor uses it to improve TYCHO. If a message cannot be saved, a copy waits in the browser and is sent later.
- Logs and exported files leave out sign-in information, and common patterns such as email addresses and phone numbers are redacted. Anything else a student types, such as a name, can still appear, so avoid typing personal information and review an exported file before sharing it.

On a shared computer, close the TYCHO tab when you finish, and do not leave downloaded transcripts or logs behind.

## Tips for Learning with TYCHO

- Paste the complete problem statement when course rules permit it.
- Explain where you are stuck instead of asking only for an answer.
- Show your work so TYCHO can respond to your reasoning.
- Use **Guided Hints** when you are working on a problem, and **Conceptual Only** when you want an idea explained.
- Mark difficult flashcards **Missed it** and revisit them with **Review missed**.
- Start a fresh conversation between unrelated problems.
- Verify every important equation, sign convention, assumption, citation, and numerical result.

## Equations and Math

TYCHO renders LaTeX mathematical notation. You may enter:

- Inline math: `\( v^2 = \mu(2/r - 1/a) \)`
- Display math: `\[ M = E - e\sin E \]`

Plain-language descriptions are also acceptable.

## Troubleshooting

### “Textbook unavailable” or the topic menu is empty

Refresh the page after GitHub Pages finishes publishing. A hard refresh or a newly opened tab may be necessary because a failed load is remembered for the current page session.

### The sign-in does not work

The access ID and the password are case-sensitive. If they are typed correctly, ask the instructor whether your ID is on the list for the course.

### TYCHO says that a limit was reached

Each person has a limit per minute and per day, and the class shares a daily limit. Wait a minute and try again; the daily limits start again the next day.

### Fresh flashcards or quizzes fail, but chat works

Try once more, or use the curated flashcards and quizzes.

## About TYCHO

TYCHO is built and maintained by the [CARE Lab](https://sites.psu.edu/carelab) — Computational Astrodynamics Research and Experiments — at Penn State University.

- **Instructor:** Dr. Roshan T. Eapen

## Issues and Feedback

If TYCHO gives incorrect guidance, cites an irrelevant section, goes outside the supplied textbook material, or behaves unexpectedly, report it to the instructor through Canvas. Useful reports include the question asked, the course and mode, and the downloaded experience log after it has been reviewed for personal information.

---

*Tycho Brahe's meticulous naked-eye observations gave Johannes Kepler the data needed to derive the laws of planetary motion that underpin much of orbital mechanics.*

## Interface Files

TYCHO has no build step. These files must be uploaded beside `index.html`:

- `tycho.css`: every style. Colours, glass and spacing are variables at the top of the file.
- `tycho-sky.svg`: the backdrop, showing Earth's limb and a Hohmann transfer.
- `tycho-courses.js`, `tycho-rag.js` and `tycho-tutor.js`: the courses, the book search, and the number checks and retries.

## Courses

TYCHO can teach several courses. Each person sees only the courses whose access list has their ID, and picks one from the title at the top. A link such as `…/TYCHO/?course=spcv` opens a course directly.

| Id | Course | Material |
|---|---|---|
| `aersp450` | Orbit and Attitude Dynamics | Private upload with Professor Eapen's textbook, Kluever, and Schaub & Junkins. Until it is uploaded, the public files beside `index.html` (the last two books only) |
| `spcv` | Signals and Vision for Aerospace | Private upload with Professor Eapen's book |
| `mca` | Modern Computational Astrodynamics | Private upload with Professor Eapen's book |

`tycho-courses.js` holds each course's name, sources, search words and teaching examples. It is public, so it must never contain notes, book text or solutions. Each course's material is `textbook_chunks.json`, `course_scope.json`, `question_bank.json` and, if its book has pictures, `figures.json`, stored in the relay under the course id (see [relay/README.md](relay/README.md)). When AERSP 450's files include Professor Eapen's book, TYCHO prefers its notation, and says so in its instructions. Until a new course's files are there, TYCHO tells students that the course is not ready and does not answer from general knowledge.

The AI service, its key, the class password and the access lists are set up once by the instructor in the relay. [relay/README.md](relay/README.md) has the steps.
