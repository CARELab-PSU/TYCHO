/* TYCHO reply helpers: private calculator, citation check, off-topic check, retry rules.
   No page access here, so each part can be tested on its own. */
const TychoTutor = (() => {

  // ══════════════════ CALCULATOR ══════════════════
  // The model writes "CALC: ..." and the page works it out. This is a small parser of its own:
  // text from the model is never run as code.
  const DEG = Math.PI / 180;
  const isVector = v => Array.isArray(v) && !Array.isArray(v[0]);
  const isMatrix = v => Array.isArray(v) && Array.isArray(v[0]);
  const fail = message => { throw new Error(message); };
  const num = v => typeof v === "number" ? v : fail("a number was expected");
  const vec = v => isVector(v) ? v : fail("a vector was expected");
  const mat = v => isMatrix(v) ? v : fail("a matrix was expected");
  const map = (v, fn) => Array.isArray(v) ? v.map(x => map(x, fn)) : fn(v);
  const dot = (a, b) => a.length === b.length ? a.reduce((s, x, i) => s + num(x) * num(b[i]), 0) : fail("sizes do not match");
  const transpose = m => mat(m)[0].map((_, j) => m.map(row => row[j]));

  function add(a, b, sign) {
    if (Array.isArray(a) !== Array.isArray(b) || (Array.isArray(a) && a.length !== b.length)) fail("sizes do not match");
    return Array.isArray(a) ? a.map((x, i) => add(x, b[i], sign)) : a + sign * b;
  }
  function multiply(a, b) {
    if (typeof a === "number") return map(b, x => a * x);
    if (typeof b === "number") return map(a, x => x * b);
    if (isMatrix(a) && isVector(b)) return a.map(row => dot(row, b));
    if (isMatrix(a) && isMatrix(b)) return a.map(row => transpose(b).map(col => dot(row, col)));
    return fail("use dot(a,b) or cross(a,b) for two vectors");
  }
  function det(m) {
    if (mat(m).length !== m[0].length || m.length > 4) fail("det needs a square matrix, 4 by 4 at most");
    if (m.length === 1) return m[0][0];
    return m[0].reduce((s, x, j) => s + (j % 2 ? -1 : 1) * x * det(m.slice(1).map(row => row.filter((_, k) => k !== j))), 0);
  }
  // Eccentric or hyperbolic anomaly from mean anomaly, in radians.
  function kepler(M, e) {
    num(M); num(e);
    if (e < 0 || e === 1) fail("kepler needs e >= 0 and e not equal to 1");
    const f = e < 1 ? x => x - e * Math.sin(x) - M : x => e * Math.sinh(x) - x - M;
    let low = e < 1 ? M - 1 : -50;
    let high = e < 1 ? M + 1 : 50;
    for (let i = 0; i < 200; i++) {
      const mid = (low + high) / 2;
      if (f(mid) > 0) high = mid; else low = mid;
    }
    return (low + high) / 2;
  }

  const wrap = fn => v => map(v, x => fn(num(x)));
  const FUNCTIONS = {
    sqrt: wrap(Math.sqrt), abs: wrap(Math.abs), exp: wrap(Math.exp), ln: wrap(Math.log), log: wrap(Math.log),
    log10: wrap(Math.log10), sin: wrap(Math.sin), cos: wrap(Math.cos), tan: wrap(Math.tan),
    asin: wrap(Math.asin), acos: wrap(Math.acos), atan: wrap(Math.atan),
    sinh: wrap(Math.sinh), cosh: wrap(Math.cosh), tanh: wrap(Math.tanh),
    asinh: wrap(Math.asinh), acosh: wrap(Math.acosh), atanh: wrap(Math.atanh),
    sind: wrap(x => Math.sin(x * DEG)), cosd: wrap(x => Math.cos(x * DEG)), tand: wrap(x => Math.tan(x * DEG)),
    asind: wrap(x => Math.asin(x) / DEG), acosd: wrap(x => Math.acos(x) / DEG), atand: wrap(x => Math.atan(x) / DEG),
    deg: wrap(x => x / DEG), rad: wrap(x => x * DEG),
    atan2: (y, x) => Math.atan2(num(y), num(x)), atan2d: (y, x) => Math.atan2(num(y), num(x)) / DEG,
    mod: (a, b) => ((num(a) % num(b)) + b) % b,
    min: (...v) => Math.min(...v.map(num)), max: (...v) => Math.max(...v.map(num)),
    norm: v => Math.hypot(...vec(v)), unit: v => map(vec(v), x => x / Math.hypot(...v)),
    dot: (a, b) => dot(vec(a), vec(b)),
    cross: (a, b) => vec(a).length === 3 && vec(b).length === 3
      ? [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] : fail("cross needs two 3-vectors"),
    transpose, det, trace: m => mat(m).reduce((s, row, i) => s + row[i], 0), kepler
  };
  const CONSTANTS = { pi: Math.PI };

  function tidyMath(text) {
    return text.replace(/[\u2212\u2013]/g, "-").replace(/[\u00d7\u00b7]/g, "*").replace(/\u00f7/g, "/")
      .replace(/\u03c0/g, "pi").replace(/\*\*/g, "^").replace(/(\d),(?=\d{3}(?!\d))(?![^[(]*[\])])/g, "$1");
  }

  function evaluate(source, variables) {
    const tokens = source.match(/\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|[A-Za-z_\u0370-\u03ff][\w\u0370-\u03ff]*|[-+*/^(),[\]]|\S/g) || [];
    let at = 0, depth = 0;
    const take = expected => tokens[at] === expected ? (at++, true) : false;
    const need = expected => take(expected) || fail(`"${expected}" is missing`);

    function sum() {
      if (++depth > 60) fail("the expression is nested too deeply");
      let value = product();
      while (tokens[at] === "+" || tokens[at] === "-") {
        const sign = tokens[at++] === "+" ? 1 : -1;
        value = add(value, product(), sign);
      }
      depth--;
      return value;
    }
    function product() {
      let value = signed();
      while (tokens[at] === "*" || tokens[at] === "/") {
        value = tokens[at++] === "*" ? multiply(value, signed()) : divide(value, signed());
      }
      return value;
    }
    const divide = (a, b) => num(b) === 0 ? fail("division by zero") : map(a, x => x / b);
    function signed() {
      let sign = 1;
      while (tokens[at] === "-" || tokens[at] === "+") if (tokens[at++] === "-") sign = -sign;
      const value = power();
      return sign === 1 ? value : map(value, x => -x);
    }
    function power() {
      const base = atom();
      return take("^") ? Math.pow(num(base), num(signed())) : base;
    }
    function list(close) {
      const items = [];
      if (take(close)) return items;
      do items.push(sum()); while (take(","));
      need(close);
      return items;
    }
    function atom() {
      const token = tokens[at++];
      if (token === undefined) fail("the expression is incomplete");
      if (/^[\d.]/.test(token)) return Number(token);
      if (token === "(") { const value = sum(); need(")"); return value; }
      if (token === "[") {
        const items = list("]");
        if (!items.length || items.length > 9) fail("a vector needs 1 to 9 entries");
        if (items.some(x => Array.isArray(x)) && !items.every(x => isVector(x) && x.length === items[0].length)) fail("matrix rows differ in length");
        return items;
      }
      if (/^[A-Za-z_\u0370-\u03ff]/.test(token)) {
        if (Object.hasOwn(variables, token)) return variables[token];
        if (take("(")) {
          const fn = Object.hasOwn(FUNCTIONS, token) ? FUNCTIONS[token] : fail(`unknown function ${token}`);
          const values = list(")");
          // A stray comma, as in sqrt(398,600), must not pass as a second value.
          if (fn.length ? values.length !== fn.length : !values.length) fail(`${token} got ${values.length} values`);
          return fn(...values);
        }
        return Object.hasOwn(CONSTANTS, token) ? CONSTANTS[token] : fail(`${token} has no value`);
      }
      return fail(`"${token}" is not understood`);
    }

    const value = sum();
    if (at < tokens.length) fail(`"${tokens[at]}" was not expected`);
    map(value, x => Number.isFinite(x) ? x : fail("the result is not a real number"));
    return value;
  }

  const show = v => Array.isArray(v) ? `[${v.map(show).join(", ")}]` : String(Number(v.toPrecision(8)));

  // Works through "a = 6678; v = sqrt(398600/a)". A bad line reports its problem and the rest still run.
  function calculate(source) {
    const variables = Object.create(null);
    return tidyMath(String(source || "")).split(/[;\n]+/).map(s => s.trim()).filter(Boolean).slice(0, 25).map(line => {
      try {
        if (line.length > 500) fail("the expression is too long");
        const assigned = /^([A-Za-z_\u0370-\u03ff][\w\u0370-\u03ff]*)\s*=(?!=)\s*(.+)$/.exec(line);
        const value = evaluate(assigned ? assigned[2] : line, variables);
        if (assigned) variables[assigned[1]] = value;
        return { line, ok: true, value, text: assigned ? `${line}  →  ${show(value)}` : `${line} = ${show(value)}` };
      } catch (error) {
        return { line, ok: false, value: null, text: `${line}  →  could not be worked out: ${error.message}` };
      }
    });
  }

  // A calculator request is a line that starts with CALC:. Anything else in that reply is a draft.
  const CALC_LINE = /^[\s>*`-]*CALC\s*:\s*(.*?)[`*\s]*$/gim;
  function calculatorRequest(reply) {
    return [...String(reply || "").matchAll(CALC_LINE)].map(match => match[1]).filter(Boolean).join("; ");
  }
  function withoutCalculatorLines(reply) {
    return String(reply || "").replace(CALC_LINE, "").replace(/\n{3,}/g, "\n\n").trim();
  }

  // ══════════════════ CITATIONS ══════════════════
  // Keeps a section number only when that section was retrieved for this reply, or the student
  // named it. A number that fails is taken out rather than left to send a student to the wrong page.
  let books = {};
  let sourceNoun = "textbook";
  let BOOK_NAME = "";
  const NUMBER = "\\d{1,2}\\.\\d{1,2}(?:\\.\\d{1,2})?";
  const MARKED = `(?:\\*{1,2}${NUMBER}\\*{1,2}|${NUMBER})`;   // "Section **2.4**"
  let REFERENCE = "";

  // Sets which books a reply may cite. Runs when a course is opened.
  function useCourse(course) {
    books = course.books;
    sourceNoun = course.sourceNoun;
    BOOK_NAME = `(?:${Object.values(books).map(book => book.cite).join("|")})`;
    REFERENCE = `(?:(${BOOK_NAME}),?\\s*(?:in\\s+)?)?(?:Sections?|Secs?\\.|\u00a7{1,2})\\s*(${MARKED}(?:(?:\\s*(?:,\\s*and|,\\s*or|,|and|or|&|\u2013|-|to|through)\\s*)(?:Sections?\\s*|\u00a7\\s*)?${MARKED})*)(?:\\s*\\(pp?\\.[^()]*\\))?(?:\\s+(?:of|in)\\s+(${BOOK_NAME}))?`;
  }

  // "2.3\u20132.5" also points at 2.4, so a range is checked section by section.
  function everySection(text) {
    const found = [...text.matchAll(new RegExp(NUMBER, "g"))];
    return found.flatMap((match, i) => {
      if (!i) return [match[0]];
      const between = text.slice(found[i - 1].index + found[i - 1][0].length, match.index);
      const from = found[i - 1][0].split(".").map(Number);
      const to = match[0].split(".").map(Number);
      const last = to.length - 1;
      const inside = [];
      if (/[\u2013-]|to|through/i.test(between) && from.length === to.length && from.slice(0, last).join() === to.slice(0, last).join()) {
        for (let n = from[last] + 1; n < to[last]; n++) inside.push([...to.slice(0, last), n].join("."));
      }
      return [...inside, match[0]];
    });
  }

  function checkCitations(reply, sections, studentText) {
    const allowed = (sections || []).flatMap(s => Object.entries(books)
      .filter(([, book]) => s.startsWith(`${book.name} \u00a7`))
      .map(([id, book]) => ({ book: id, number: /^\d+(?:\.\d+)+/.exec(s.slice(book.name.length + 2))?.[0] })))
      .filter(entry => entry.number);
    const bookKey = name => name ? Object.keys(books).find(id => new RegExp(`^${books[id].cite}$`, "i").test(name)) || "" : "";
    const named = [...String(studentText || "").matchAll(new RegExp(
      `(?:(${BOOK_NAME}),?\\s*)?(?:sections?|sec\\.?|chapter|ch\\.?|\u00a7)\\s*(${NUMBER})(?:\\s+(?:of|in)\\s+(${BOOK_NAME}))?`, "gi"))]
      .map(match => ({ book: bookKey(match[1] || match[3]), number: match[2] }));
    const supported = (number, name) => {
      const book = bookKey(name);
      return named.some(entry => entry.number === number && (!book || !entry.book || entry.book === book)) ||
        allowed.some(entry => (!book || entry.book === book) && (entry.number === number || entry.number.startsWith(number + ".")));
    };
    const removed = [];

    const judge = (book, numbers) => {
      const all = everySection(numbers);
      const kept = all.filter(number => supported(number, book));
      return { all, kept };
    };
    const clean = text => {
      // "(see Kluever Section 11.4)" and "Review Section 11.4." go entirely when nothing in them holds up.
      const aside = new RegExp(`\\s*\\((?:see\\s+|cf\\.\\s+|from\\s+|in\\s+)?${REFERENCE}[^()]{0,60}\\)`, "gi");
      const pointer = new RegExp(`(^|[.!?:]\\s+|\\n)(?:(?:You can\\s+|Please\\s+)?(?:see|review|revisit|refer to|check|check out|read|look at|take a look at|have a look at))\\s+${REFERENCE}(?:(?!\\d\\.\\d)[^.!?()\\n]){0,60}[.!](?=\\s|$)`, "gi");
      const drop = (match, lead, before, numbers, after) => {
        const book = before || after;
        const { all, kept } = judge(book, numbers);
        if (kept.length) return match;
        removed.push(...all);
        return lead;
      };
      return text
        .replace(aside, (match, before, numbers, after) => drop(match, "", before, numbers, after))
        .replace(pointer, (match, lead, before, numbers, after) => drop(match, lead.replace(/\s+$/, ""), before, numbers, after))
        .replace(new RegExp(REFERENCE, "gi"), (match, before, numbers, after, offset, whole) => {
          const book = before || after;
          const { all, kept } = judge(book, numbers);
          if (kept.length === all.length) return match;
          removed.push(...all.filter(number => !kept.includes(number)));
          if (kept.length) return `${book ? book + " " : ""}Section${kept.length > 1 ? "s" : ""} ${kept.join(" and ")}`;
          if (book) return book.replace(/[\u2019']s?$/, "");
          const the = /\bthe\s+$/i.test(whole.slice(0, offset)) ? "" : "the ";
          const start = /(^|[.!?]\s+|\n\s*)\*{0,2}$/.test(whole.slice(0, offset));
          return (start && the ? "The " : the) + (sourceNoun !== "textbook" ? sourceNoun : all.length > 1 ? "textbook sections" : "textbook");
        });
    };
    // Equations are left exactly as written.
    const text = String(reply || "").split(/(\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$)/)
      .map((part, i) => i % 2 ? part : clean(part)).join("").replace(/\*{1,2}[.,;:]+\*{1,2}/g, "").trim();
    return { text: removed.length ? text : String(reply || ""), removed: [...new Set(removed)] };
  }

  // ══════════════════ OFF-TOPIC CHECK ══════════════════
  // Only an opening message can be turned away here. Inside a conversation, a bare number, an
  // equation or a short question is an answer or a follow-up, so TYCHO itself judges those with the history in view.
  function judgeMessage(text, { matched, courseTopic, continuing, contentWords }) {
    const value = String(text || "").trim();
    if (matched) return { allowed: true, reason: "textbook_grounded" };
    if (continuing) return { allowed: true, reason: "continuing_conversation" };
    if (courseTopic) return { allowed: true, reason: "course_topic_without_section" };
    if (/[=^\u221a\u222b]|\\\w+|\d\s*[-+*/]\s*\d/.test(value)) return { allowed: true, reason: "student_working" };
    if (!contentWords) return { allowed: true, reason: "opening_without_topic" };
    if (value.length <= 120 && /\b(?:idk|i'?m (?:stuck|lost|confused)|don'?t (?:know|get|understand)|no (?:idea|clue)|(?:my |the )?home ?work|hw ?\d*)\b/i.test(value)) {
      return { allowed: true, reason: "opening_asks_for_help" };
    }
    return { allowed: false, reason: "no_reliable_textbook_section" };
  }

  // ══════════════════ FAILED REPLIES ══════════════════
  class ReplyError extends Error {
    constructor(message, status) { super(message); this.name = "ReplyError"; this.status = status; }
  }
  // Seconds to wait before asking again, or null to stop. The relay already tries its backup model,
  // so this only covers short faults. Each retry counts toward the student's limit, so there are few.
  function retryDelay(error, attempt, elapsedMs) {
    if (elapsedMs > 40000) return null;
    const network = error?.name === "TypeError";
    if (network || [500, 502].includes(error?.status)) return [2, 5][attempt] ?? null;
    if (error?.status === 429 && /busy/i.test(error.message)) return [8][attempt] ?? null;
    return null;
  }
  function failureMessage(error) {
    if (error?.name === "TypeError") return "TYCHO could not be reached. Check your internet connection.";
    if (error?.name === "TimeoutError" || error?.name === "AbortError") return "The AI service took too long to answer.";
    if (error?.name === "ReplyError" && error.message) return error.message;
    return "Something went wrong while getting an answer.";
  }

  return {
    useCourse, calculate, calculatorRequest, withoutCalculatorLines, checkCitations,
    judgeMessage, ReplyError, retryDelay, failureMessage
  };
})();
