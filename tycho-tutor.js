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
  const dot = (a, b) => a.length === b.length ? a.reduce((s, x, i) => add(s, multiply(x, b[i]), 1), 0) : fail("sizes do not match");
  const transpose = m => mat(m)[0].map((_, j) => m.map(row => row[j]));

  // A complex number is { re, im }. One with no imaginary part goes back to being a plain number.
  const isComplex = v => typeof v === "object" && v !== null && !Array.isArray(v);
  const re = v => isComplex(v) ? v.re : num(v);
  const im = v => isComplex(v) ? v.im : 0;
  const magnitude = v => Math.hypot(re(v), im(v));
  function complex(x, y) {
    const tiny = 1e-13 * Math.hypot(x, y);      // what rounding leaves behind, as in exp(j*pi)
    return Math.abs(y) <= tiny ? x : { re: Math.abs(x) <= tiny ? 0 : x, im: y };
  }
  const times = (a, b) => typeof a === "number" && typeof b === "number" ? a * b
    : complex(re(a) * re(b) - im(a) * im(b), re(a) * im(b) + im(a) * re(b));
  const over = (a, b) => typeof a === "number" && typeof b === "number" ? a / b
    : map(times(a, complex(re(b), -im(b))), x => typeof x === "number" ? x / magnitude(b) ** 2 : complex(x.re / magnitude(b) ** 2, x.im / magnitude(b) ** 2));
  const expComplex = v => typeof v === "number" ? Math.exp(v) : complex(Math.exp(v.re) * Math.cos(v.im), Math.exp(v.re) * Math.sin(v.im));
  function raise(base, exponent) {
    if (!isComplex(base)) return isComplex(exponent) ? expComplex(times(Math.log(base), exponent)) : Math.pow(num(base), exponent);
    if (!Number.isInteger(exponent) || Math.abs(exponent) > 64) fail("a complex number needs a whole-number power");
    let value = 1;
    for (let i = 0; i < Math.abs(exponent); i++) value = times(value, base);
    return exponent < 0 ? over(1, value) : value;
  }

  function add(a, b, sign) {
    if (Array.isArray(a) !== Array.isArray(b) || (Array.isArray(a) && a.length !== b.length)) fail("sizes do not match");
    return Array.isArray(a) ? a.map((x, i) => add(x, b[i], sign))
      : typeof a === "number" && typeof b === "number" ? a + sign * b : complex(re(a) + sign * re(b), im(a) + sign * im(b));
  }
  function multiply(a, b) {
    if (!Array.isArray(a)) return map(b, x => times(a, x));
    if (!Array.isArray(b)) return map(a, x => times(x, b));
    if (isMatrix(a) && isVector(b)) return a.map(row => dot(row, b));
    if (isMatrix(a) && isMatrix(b)) return a.map(row => transpose(b).map(col => dot(row, col)));
    return fail("use dot(a,b) or cross(a,b) for two vectors");
  }
  function det(m) {
    if (mat(m).length !== m[0].length || m.length > 4) fail("det needs a square matrix, 4 by 4 at most");
    if (m.length === 1) return m[0][0];
    return m[0].reduce((s, x, j) => s + (j % 2 ? -1 : 1) * x * det(m.slice(1).map(row => row.filter((_, k) => k !== j))), 0);
  }
  function inverse(m) {
    const d = det(m);
    if (Math.abs(d) < 1e-14) fail("the matrix has no inverse");
    if (m.length === 1) return [[1 / d]];
    const minor = (i, j) => m.filter((_, a) => a !== i).map(row => row.filter((_, b) => b !== j));
    return m.map((row, i) => row.map((_, j) => ((i + j) % 2 ? -1 : 1) * det(minor(j, i)) / d));
  }
  const total = v => vec(v).reduce((s, x) => add(s, x, 1), 0);
  const mean = v => over(total(v), v.length);
  const variance = v => v.length > 1 ? vec(v).reduce((s, x) => s + (num(x) - mean(v)) ** 2, 0) / (v.length - 1) : fail("var needs two or more values");
  const convolve = (a, b) => Array.from({ length: vec(a).length + vec(b).length - 1 }, (_, n) =>
    a.reduce((s, x, m) => b[n - m] === undefined ? s : add(s, times(x, b[n - m]), 1), 0));
  const fourier = (v, sign) => vec(v).map((_, m) => v.reduce((s, x, n) =>
    add(s, times(x, expComplex(complex(0, sign * 2 * Math.PI * ((m * n) % v.length) / v.length))), 1), 0));
  function eigenvalues(m) {
    if (mat(m).length !== 2 || m[0].length !== 2) fail("eig works for 2 by 2 matrices only");
    const half = (num(m[0][0]) + num(m[1][1])) / 2;
    const root = half ** 2 - det(m);
    return root < 0 ? fail("the eigenvalues are not real") : [half + Math.sqrt(root), half - Math.sqrt(root)];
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
    sqrt: wrap(Math.sqrt), abs: v => map(v, magnitude), exp: v => map(v, expComplex), ln: wrap(Math.log), log: wrap(Math.log),
    log10: wrap(Math.log10), sin: wrap(Math.sin), cos: wrap(Math.cos), tan: wrap(Math.tan),
    asin: wrap(Math.asin), acos: wrap(Math.acos), atan: wrap(Math.atan),
    sinh: wrap(Math.sinh), cosh: wrap(Math.cosh), tanh: wrap(Math.tanh),
    asinh: wrap(Math.asinh), acosh: wrap(Math.acosh), atanh: wrap(Math.atanh),
    sind: wrap(x => Math.sin(x * DEG)), cosd: wrap(x => Math.cos(x * DEG)), tand: wrap(x => Math.tan(x * DEG)),
    asind: wrap(x => Math.asin(x) / DEG), acosd: wrap(x => Math.acos(x) / DEG), atand: wrap(x => Math.atan(x) / DEG),
    deg: wrap(x => x / DEG), rad: wrap(x => x * DEG),
    atan2: (y, x) => Math.atan2(num(y), num(x)), atan2d: (y, x) => Math.atan2(num(y), num(x)) / DEG,
    mod: (a, b) => ((num(a) % num(b)) + b) % b,
    min: (...v) => Math.min(...v.flat().map(num)), max: (...v) => Math.max(...v.flat().map(num)),
    real: v => map(v, re), imag: v => map(v, im), conj: v => map(v, x => complex(re(x), -im(x))),
    angle: v => map(v, x => Math.atan2(im(x), re(x))), angled: v => map(v, x => Math.atan2(im(x), re(x)) / DEG),
    fft: v => fourier(v, -1), ifft: v => map(fourier(v, 1), x => over(x, v.length)),
    sum: v => total(v), mean, var: variance, std: v => Math.sqrt(variance(v)), conv: (a, b) => convolve(a, b),
    // Lags run from -(length of g - 1) to (length of f - 1), and a positive lag means that f is late.
    xcorr: (f, g) => convolve(f, vec(g).map(x => complex(re(x), -im(x))).reverse()),
    inv: inverse, eig: eigenvalues,
    norm: v => Math.hypot(...vec(v).map(magnitude)), unit: v => map(vec(v), x => x / Math.hypot(...v)),
    dot: (a, b) => dot(vec(a), vec(b)),
    cross: (a, b) => vec(a).length === 3 && vec(b).length === 3
      ? [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] : fail("cross needs two 3-vectors"),
    transpose, det, trace: m => mat(m).reduce((s, row, i) => s + row[i], 0), kepler
  };
  const CONSTANTS = { pi: Math.PI, j: { re: 0, im: 1 } };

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
    const divide = (a, b) => magnitude(b) === 0 ? fail("division by zero") : map(a, x => over(x, b));
    function signed() {
      let sign = 1;
      while (tokens[at] === "-" || tokens[at] === "+") if (tokens[at++] === "-") sign = -sign;
      const value = power();
      return sign === 1 ? value : map(value, x => times(-1, x));
    }
    function power() {
      const base = atom();
      return take("^") ? raise(base, signed()) : base;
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
      if (/^[\d.]/.test(token)) return take("j") ? complex(0, Number(token)) : Number(token);   // 2j
      if (token === "(") { const value = sum(); need(")"); return value; }
      if (token === "[") {
        const items = list("]");
        if (!items.length || items.length > 16) fail("a vector needs 1 to 16 entries");
        if (items.some(x => Array.isArray(x)) && !items.every(x => isVector(x) && x.length === items[0].length)) fail("matrix rows differ in length");
        return items;
      }
      if (/^[A-Za-z_\u0370-\u03ff]/.test(token)) {
        if (Object.hasOwn(variables, token)) return variables[token];
        if (take("(")) {
          const fn = Object.hasOwn(FUNCTIONS, token) ? FUNCTIONS[token] : fail(`unknown function ${token}`);
          const from = at;
          const values = list(")");
          // sin(delta_i/2) with delta_i = 11.5 is an angle in degrees given to a function in radians.
          const inside = tokens.slice(from, at - 1);
          if (/^(?:sin|cos|tan)$/.test(token) && /^-?[A-Za-z_]\w*(?:[*/][\d.]+)?$/.test(inside.join("")) &&
              Math.abs(evaluate(inside.find(part => /^[A-Za-z_]/.test(part)), variables)) > 2 * Math.PI) {
            fail(`the angle looks like degrees, so use ${token}d`);
          }
          // A stray comma, as in sqrt(398,600), must not pass as a second value.
          if (fn.length ? values.length !== fn.length : !values.length) fail(`${token} got ${values.length} values`);
          return fn(...values);
        }
        if (Object.hasOwn(CONSTANTS, token)) return CONSTANTS[token];
        if (token === "e" && tokens[at] === "^") fail("write exp(...) for powers of e");
        // "deltai" after "delta_i=..." is the same name written two ways, unless two names fit.
        const plain = name => name.replace(/_/g, "").toLowerCase();
        const similar = Object.keys(variables).filter(name => plain(name) === plain(token));
        return similar.length === 1 ? variables[similar[0]] : fail(`${token} has no value`);
      }
      return fail(`"${token}" is not understood`);
    }

    const value = sum();
    if (at < tokens.length) fail(`"${tokens[at]}" was not expected`);
    map(value, x => Number.isFinite(re(x)) && Number.isFinite(im(x)) ? x : fail("the result is not a real number"));
    return value;
  }

  const show = v => Array.isArray(v) ? `[${v.map(show).join(", ")}]`
    : isComplex(v) ? `${show(v.re)}${v.im < 0 ? "-" : "+"}${show(Math.abs(v.im))}j` : String(Number(v.toPrecision(8)));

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

  // ══════════════════ CHECKING A STUDENT'S NUMBERS ══════════════════
  // Asked to use the calculator when it needs to, a model may judge a number by eye and tell a
  // student that a right answer is wrong. So the page decides: a message that states a result gets
  // its own request, whose only job is to set up the calculation, before the reply is written.
  const CHECK_PROMPT = `You set up calculations that check a student's work in an aerospace engineering course. You never talk to the student.

Look at the student's LATEST message. If it states numerical results that the student worked out, recompute each of them yourself, starting from the data given in the problem. If it compares options (better, cheaper, faster), compute both options.

Reply with ONLY lines that start with CALC: and nothing else. Example of the format:
CALC: mu=398600; RE=6378; r=RE+500; v_circular=sqrt(mu/r); period_min=2*pi*sqrt(r^3/mu)/60

Rules:
- Start from the given data, not from the student's own results. Use an earlier result of the student only when the given data are not in the conversation.
- Never copy the number you are checking into the calculation.
- Choose the method the problem calls for. Think about which orbit, radius, frame, sign and unit applies before you write.
- Give each result a descriptive name, in the unit the student used.
- In orbit problems, unless the problem says otherwise: Earth mu=398600 km^3/s^2 and radius 6378 km. An altitude is not a radius.
- Only calculate. Leave out conditions and comparisons such as if, < or >: the values are compared for you.
- Spell each name the same way every time.
- One assignment per step, separated by semicolons. Plain numbers and * / ^ ( ). Write every multiplication sign. No LaTeX, no comments, no units.
- Available: sqrt, exp, ln, log10, abs, min, max, mod; sin, cos, tan, asin, acos, atan, atan2 in radians; sind, cosd, tand, asind, acosd, atand, atan2d in degrees; sinh, cosh, tanh, asinh, acosh, atanh; vectors [1,2,3] with dot, cross, norm, unit; matrices [[1,0],[0,1]] with *, transpose, det, trace, inv, eig (2 by 2); lists with sum, mean, var, std, conv(f,h), xcorr(f,g), fft, ifft; complex numbers such as 3+2j with abs, angle, angled (degrees), real, imag, conj; kepler(M,e) gives the anomaly in radians.
- Write powers of e as exp(...). A decibel value is 10*log10 of a power ratio, or 20*log10 of an amplitude ratio.

If the student states no result of their own (for example, they only paste a problem or repeat given data), or the conversation does not hold the data needed, reply with exactly: NONE`;

  // Numbers that could be results: not exponents, subscripts, list numbers, or problem and section numbers.
  function statedNumbers(text) {
    const cleaned = tidyMath(String(text || ""))
      .replace(/\b(real|imaginary) parts?\b/gi, "$1 value")       // not "part 2" of a problem
      .replace(/\b(?:problems?|prob|questions?|exercises?|examples?|sections?|sec|chapters?|ch|figures?|fig|eqs?|equations?|parts?|steps?|hw|homework|pages?|p)\b\.?\s*#?\(?\d+(?:\.\d+)*\)?/gi, " ")
      .replace(/\u00a7\s*[\d.]+/g, " ")
      .replace(/^\s*\d+[.)]\s+/gm, " ")
      .replace(/\\times/g, "*").replace(/(\d)\s*[x*]\s*10\s*\^\s*\{?\(?([+-]?\d+)\)?\}?/gi, "$1e$2")
      .replace(/\^\s*\{?\(?[+-]?\d+(?:\/\d+)?\)?\}?/g, " ")
      .replace(/(^|[^\d.])[A-Za-z_]+_?\{?\d+\}?/g, "$1 ");
    return [...cleaned.matchAll(/(?<![\w.])-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)]
      .map(match => ({ text: match[0], value: Number(match[0]) })).filter(entry => Number.isFinite(entry.value));
  }

  function needsNumberCheck(text, earlierStudentText) {
    if (statedNumbers(text).length) return true;
    return /\b(?:better|cheaper|cheapest|lower|higher|larger|smaller|faster|slower|best|wins?)\b/i.test(String(text || "")) &&
      statedNumbers(earlierStudentText).length > 0;
  }

  // A line such as better=if(a<b,"single","double") is a verdict, not a calculation. The values it
  // compares are already there, so it is dropped instead of being reported as an error.
  function runCheck(answer) {
    const steps = calculatorRequest(answer).split(";").filter(step => !/\bif\s*\(|[<>?"\u2264\u2265]|==/.test(step));
    return calculate(steps.join(";"));
  }

  // Compared in code, so no model has to judge whether two numbers agree. `confirmed` holds the
  // numbers already found right in this chat, as { text, name }.
  function compareNumbers(text, results, confirmed = []) {
    const computed = results.filter(result => result.ok).flatMap(result => {
      const [, name, right] = /^([^=\s]+)\s*=\s*(.*)$/.exec(result.line) || [null, result.line, ""];
      return [result.value].flat(2).flatMap(value => !isComplex(value) ? { name, value }
        : [{ name: `the real part of ${name}`, value: value.re }, { name: `the imaginary part of ${name}`, value: value.im },
          { name: `the magnitude of ${name}`, value: magnitude(value) }]).map(item => ({ ...item, given: /^-?[\d.]+(?:e[+-]?\d+)?$/i.test(right) }));
    });
    const inputs = new Set(results.flatMap(result => statedNumbers(result.line).map(entry => entry.value)));
    const scales = [[1, ""], [1000, " in units 1000 times smaller"], [0.001, " in units 1000 times larger"],
      [1 / DEG, " in degrees"], [DEG, " in radians"]];
    return statedNumbers(text).map(entry => {
      for (const [scale, note] of scales) {
        // Closest first: two computed values can both be within the tolerance.
        const nearest = [...computed].sort((a, b) => Math.abs(entry.value - a.value * scale) - Math.abs(entry.value - b.value * scale));
        for (const item of nearest) {
          const target = item.value * scale;
          const size = Math.abs(target);
          const decimals = (/\.(\d+)/.exec(entry.text)?.[1] || "").length;
          const rounding = /e/i.test(entry.text) ? 0 : Math.min(0.51 * 10 ** -decimals, size * 0.05);
          // Unit changes need a closer match, because more scales mean more chance matches.
          const tolerance = scale === 1 ? Math.max(size * 0.01, rounding) : size * 0.002;
          if (Math.abs(entry.value - target) <= tolerance) return { ...entry, status: item.given ? "given" : "agrees", name: item.name, note };
        }
      }
      const before = confirmed.find(item => Number(item.text) === entry.value);
      if (before) return { ...entry, status: "agrees", name: before.name, note: "" };
      return { ...entry, status: inputs.has(entry.value) ? "given" : "unmatched", name: "", note: "" };
    });
  }

  function confirmedNote(confirmed) {
    return confirmed.length
      ? `FOUND RIGHT EARLIER IN THIS CHAT: ${confirmed.map(item => `the student's ${item.text} is ${item.name}`).join("; ")}. These are settled. Do not ask the student to work them out, complete or check them again.\n`
      : "";
  }

  // What the reply writer is told. Empty when nothing could be worked out.
  function checkReport(text, results, confirmed = []) {
    if (!results.some(result => result.ok)) return "";
    const compared = compareNumbers(text, results, confirmed);
    const agrees = compared.filter(entry => entry.status === "agrees");
    const unmatched = compared.filter(entry => entry.status === "unmatched");
    return "[PRIVATE CHECK OF THE STUDENT'S NUMBERS, not written by the student]\n" +
      results.map(result => result.text).join("\n") + "\n" +
      (agrees.length ? `AGREES: ${agrees.map(entry => `the student's ${entry.text} is ${entry.name}${entry.note}`).join("; ")}.\n` : "") +
      (unmatched.length ? `No calculated value matches: ${unmatched.map(entry => entry.text).join(", ")}.\n` : "") +
      confirmedNote(confirmed) +
      "How to use this:\n" +
      "- A number that agrees is RIGHT, provided the name is the quantity the student means. Say so in your first sentence, and do not ask the student to recheck, re-derive or justify it.\n" +
      "- A number with no match may be given data, the result of another valid method, or a mistake. Call it wrong only if the calculation covers that same quantity and you can name the mistake. Otherwise ask how they got it, without hinting that it is wrong.\n" +
      "- When you compare options, rely on these values and on numbers found right earlier, not on your impression. If the student's conclusion follows from them, say that the conclusion is right too, and do not ask for more work before accepting it.\n" +
      "- A line that could not be worked out says nothing about the student's work. Do not raise doubts because of it.\n" +
      "- Do not mention this check, and do not reveal any calculated value the student has not already stated.";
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
    CHECK_PROMPT, needsNumberCheck, runCheck, compareNumbers, confirmedNote, checkReport,
    judgeMessage, ReplyError, retryDelay, failureMessage
  };
})();
