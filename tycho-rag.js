/* TYCHO client-side BM25 retrieval with soft syllabus relevance boosts.
   Books, synonyms and routes belong to a course and come from tycho-courses.js. */
const TychoRAG = (() => {
  const STOP = new Set(("how do i we you your find get compute calculate derive explain tell show the a an of and or " +
    "to from for in on with is are was what why when where which it its this that these using use used between " +
    "can could should would does did not no yes my me us if then about there here also just like need want help " +
    "please problem question hi hello hey tycho thanks thank ok okay yes yeah sure got make makes made sense exam " +
    "topic topics class course today tonight review material").split(" "));

  let chunks = [];
  let docs = [];
  let df = new Map();
  let avgdl = 0;
  let scope = null;
  let compiledTopics = [];
  let ready = false;
  let problems = new Map();      // "K:7.3" -> { id, book, number, page, text }
  let figures = new Map();       // "E:1.6" -> { id, book, number, caption, piece, width, height }
  let courseVocabulary = [];     // terms used to repair misspelled topic words

  // Set from the course when its material is loaded.
  let BOOKS = {};
  let NORMALIZE = [];
  let SYN = {};
  let SECTION_ROUTES = [];
  let SYMBOLS = {};
  let SYMBOL_QUESTION = null;

  function useCourse(course) {
    BOOKS = course.books;
    ({ normalize: NORMALIZE, synonyms: SYN, routes: SECTION_ROUTES, symbols: SYMBOLS } = course.search);
    // The tokenizer ignores single letters, so a question about e or h alone has nothing to search for.
    const letters = Object.keys(SYMBOLS).join("");
    SYMBOL_QUESTION = letters ? new RegExp(
      "(?:find|get|solve for|calculate|compute|determine|derive|what(?:'s|\u2019s| is)|formula for|equation for)\\s+" +
      "(?:the\\s+)?([" + letters + "])(?:_?\\d)?\\s*[?.!]*$", "i") : null;
  }

  // The book a student names, or "" when they do not say.
  const askedBook = text => Object.keys(BOOKS).find(id => BOOKS[id].asked.test(text)) || "";

  function normalizeText(text) {
    let s = String(text || "").toLowerCase();
    for (const [re, rep] of NORMALIZE) s = s.replace(re, rep);
    return s;
  }

  // Equations written in LaTeX would otherwise fill the index with words such as "frac" and "mathbf".
  const plainText = text => String(text || "").replace(/\\(?:begin|end)\{[a-z]+\*?\}|\\[a-zA-Z]+/g, " ");

  function tokenize(text) {
    const raw = normalizeText(text).match(/[a-z]{2,}|[a-z]\d+|\d+/g) || [];
    return raw.filter(w => !STOP.has(w));
  }

  function searchTokens(text) {
    const symbol = SYMBOL_QUESTION?.exec(String(text || "").trim());
    const words = symbol ? `${text} ${SYMBOLS[symbol[1]] || SYMBOLS[symbol[1].toLowerCase()]}` : text;
    return tokenize(words).map(word => df.has(word) || word.length < 5 ? word : closestTerm(word) || word);
  }

  function editDistance(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      row = next;
    }
    return row[b.length];
  }

  // Repairs a misspelled course term ("hohman", "eccentrcity"). Only course vocabulary is offered, and
  // the first two letters must agree, so unrelated words are left alone.
  function closestTerm(word) {
    let best = "";
    let bestDistance = Math.min(3, Math.floor(word.length / 3.5)) + 1;
    for (const term of courseVocabulary) {
      if (term.slice(0, 2) !== word.slice(0, 2) || Math.abs(term.length - word.length) >= bestDistance) continue;
      const distance = editDistance(word, term);
      if (distance < bestDistance) { best = term; bestDistance = distance; }
    }
    return best;
  }

  // ── End-of-chapter problems ──
  // A problem number (12.7) is not a section number, and the chunks carry no problem field,
  // so the numbered statements are read out of each chapter's problem pages once at load.
  // A book whose problems were already separated lists them in the file instead.
  function buildProblemIndex(listed) {
    const index = new Map((listed || []).filter(item => BOOKS[item.b]).map(item => [`${item.b}:${item.n}`,
      { id: `${item.b}:${item.n}`, book: BOOKS[item.b].name, number: item.n, page: item.p || "", partial: false, text: item.t }]));
    for (const book of Object.keys(BOOKS)) {
      const list = chunks.filter(chunk => chunk.b === book);
      const chapterStart = n => list.findIndex(chunk => new RegExp(`^${n}\\.1(?:\\.\\d+)*\\s`).test(chunk.s || "") &&
        !/^\d+\.\d+\s+(?:repeat|determine|derive|write|consider|given)\b/i.test(chunk.s));
      for (let chapter = 1; chapter <= 18; chapter++) {
        const from = chapterStart(chapter);
        if (from < 0) continue;
        const later = chapterStart(chapter + 1);
        const pages = list.slice(from, later > from ? later : list.length);
        const heading = BOOKS[book].problemHeading?.(chapter) || new RegExp(`\\b(?:Problems|Exercises)\\s+${chapter}\\.1\\s`);
        const first = pages.findIndex(chunk => heading.test(chunk.t || ""));
        if (first >= 0) readProblems(book, chapter, pages.slice(first), heading, index);
      }
    }
    return index;
  }

  // True when a chunk's "section title" is really the start of a numbered problem.
  function isProblemTitle(chunk) {
    const match = /^(\d+\.\d+)\s+(.{12,})$/.exec(chunk.s || "");
    const problem = match && problems.get(`${chunk.b}:${match[1]}`);
    return Boolean(problem && problem.text.includes(match[2].slice(0, 30)));
  }

  function readProblems(book, chapter, pages, heading, index) {
    let text = "";
    let previousSection = "";
    const pageAt = [];
    for (const chunk of pages) {
      let part = (chunk.t || "").trim();
      // Some statements were stored as section titles ("4.27 Determine the MRO state...").
      const newTitle = chunk.s !== previousSection && previousSection && new RegExp(`^${chapter}\\.\\d+\\s`).test(chunk.s);
      previousSection = chunk.s;
      if (newTitle) {
        part = `${chunk.s} ${part}`;
      } else {
        for (let size = Math.min(part.length, text.length, 900); size > 20; size--) {
          if (text.endsWith(part.slice(0, size))) { part = part.slice(size); break; }
        }
      }
      pageAt.push([text.length, chunk.p]);
      text += (newTitle ? " " : "") + part;
    }
    const start = heading.exec(text);
    if (!start) return;

    const marker = new RegExp(`(\\S*)\\s+${chapter}\\.(\\d{1,2})\\s+(?:[^\\x00-\\x7f]\\s*)?(?=[A-Z])`, "g");
    marker.lastIndex = start.index;
    const found = [];
    let last = 0;
    for (let match; (match = marker.exec(text));) {
      const number = Number(match[2]);
      marker.lastIndex = match.index + match[0].length - 1;
      const matlab = /MATLAB\s+Problem$/.test(text.slice(0, match.index + match[1].length));
      if (!matlab && /^(?:figures?|examples?|problem|sections?|eqs?\.?|equations?|tables?|in|see|and|from|chapter)$/i.test(match[1])) continue;
      if (number <= last || number > last + 8) continue;
      found.push({ number, at: match.index + match[1].length, body: match.index + match[0].length });
      last = number;
    }

    // "Problems 3.25–3.27 involve the LADEE spacecraft..." belongs to each problem it names.
    const shared = [];
    const range = new RegExp(`Problems ${chapter}\\.(\\d+)\\s*(?:[\u2013-]|and|through|to)\\s*${chapter}\\.(\\d+)\\s+(?:involve|pertain|refer|use|are|concern|deal|consider)`, "g");
    range.lastIndex = start.index;
    for (let match; (match = range.exec(text));) {
      const next = found.find(item => item.at > match.index);
      shared.push({ from: Number(match[1]), to: Number(match[2]), at: match.index, text: text.slice(match.index, next ? next.at : text.length).trim() });
    }

    // A few statements are absent from the chunk file. Keep what the group note says about them.
    for (const note of shared) {
      for (let n = note.from; n <= note.to; n++) {
        const number = `${chapter}.${n}`;
        index.set(`${book}:${number}`, { id: `${book}:${number}`, book: BOOKS[book].name, number, page: "", text: note.text.slice(0, 2200), partial: true });
      }
    }
    found.forEach((item, i) => {
      let end = i + 1 < found.length ? found[i + 1].at : text.length;
      for (const note of shared) if (note.at > item.at && note.at < end) end = note.at;
      const note = shared.find(entry => item.number >= entry.from && item.number <= entry.to);
      const body = text.slice(item.body, end).trim();
      const page = [...pageAt].reverse().find(([at, p]) => at <= item.at && p)?.[1] || "";
      const number = `${chapter}.${item.number}`;
      index.set(`${book}:${number}`, {
        id: `${book}:${number}`,
        book: BOOKS[book].name,
        number,
        page,
        partial: false,
        text: ((note ? note.text + "\n" : "") + body).slice(0, 2200)
      });
    });
  }

  const PROBLEM_REFERENCE = /(?:\bproblems?|\bprob\.?|\bquestions?|\bexercises?|\bhw\b[^.\d]{0,12})\s*#?\s*P?(\d{1,2}\.\d{1,2})(?![\d.]*\d)/i;

  // Finds the numbered problem a student names. "Section 12.7" never matches.
  // The statement may lean on another problem ("Repeat Problem 10.1"), which is returned as `related`.
  function findProblem(text) {
    const value = String(text || "");
    const match = PROBLEM_REFERENCE.exec(value);
    if (!match) return null;
    const asked = askedBook(value);
    // The other book is only tried when the student did not say which one they mean.
    const problem = (asked ? [asked] : Object.keys(BOOKS)).map(book => problems.get(`${book}:${match[1]}`)).find(Boolean);
    if (problem) {
      const other = /Problem (\d+\.\d+)/.exec(problem.text);
      const related = other && other[1] !== problem.number && problems.get(`${problem.id.split(":")[0]}:${other[1]}`);
      // Two books can use the same number, which matters when the student did not name one.
      const alternatives = asked ? [] : Object.keys(BOOKS).map(book => problems.get(`${book}:${match[1]}`))
        .filter(item => item && item.id !== problem.id && !item.partial);
      return { ...problem, related: related || null, alternatives };
    }
    return { id: `missing:${match[1]}`, number: match[1], book: "", page: "", text: "", partial: true, related: null };
  }

  // "Professor Eapen's" after being asked which book a problem comes from.
  function switchBook(problem, text) {
    const asked = problem?.alternatives?.length ? askedBook(text) : "";
    return asked && problem.alternatives.some(item => item.id.startsWith(`${asked}:`))
      ? findProblem(`${BOOKS[asked].name} problem ${problem.number}`) : null;
  }

  // Finds chunks for a section the student names by number.
  function namedSections(text) {
    const value = String(text || "");
    const match = /(?:\bsections?|\bsec\.?|\u00a7)\s*(\d{1,2}(?:\.\d{1,2}){1,2})/i.exec(value);
    if (!match) return [];
    const book = askedBook(value);
    const pattern = new RegExp(`^${match[1].replace(/\./g, "\\.")}(?:\\.\\d+)*\\s`);
    const hits = [];
    const order = Object.keys(BOOKS).sort((a, b) => Number(Boolean(BOOKS[b].primary)) - Number(Boolean(BOOKS[a].primary)));
    for (const only of book ? [book] : order) {
      chunks.forEach((chunk, i) => {
        if (chunk.b === only && docs[i].searchable && pattern.test(chunk.s || "")) hits.push(i);
      });
      if (hits.length) break;
    }
    return hits;
  }

  // ── Figures ──
  // Only books whose pictures were uploaded list their figures. A mention counts for such a book
  // unless the words around it name another one ("Figure 3.2 in Kluever").
  const FIGURE_MENTION = /\bfig(?:ures?|s?\.|s)?\s*((?:\d{1,2}\.\d{1,3})(?:\s*(?:,|and|to|or|&|[-\u2013])\s*(?:and\s+)?\d{1,2}\.\d{1,3})*)/gi;
  function figuresNamed(text, books = Object.keys(BOOKS)) {
    const found = new Map();
    const value = String(text || "");
    if (!figures.size) return [];
    for (const match of value.matchAll(FIGURE_MENTION)) {
      const end = match.index + match[0].length;
      const before = value.slice(Math.max(0, match.index - 40), match.index).split(/[.!?;\n]\s/).pop();
      const after = /^\s*(?:\([^)]{0,40}\)|(?:in|of|from)\b[^.!?;,\n]{0,40})/.exec(value.slice(end))?.[0] || "";
      const said = askedBook(after) || askedBook(before);
      for (const number of match[1].match(/\d+\.\d+/g)) {
        const figure = books.filter(book => !said || book === said).map(book => figures.get(`${book}:${number}`)).find(Boolean);
        if (figure) found.set(figure.id, figure);
      }
    }
    return [...found.values()];
  }

  // The chunk that carries the caption of a figure the student names.
  function namedFigureChunks(text) {
    return figuresNamed(text).slice(0, 2).flatMap(figure => {
      const at = chunks.findIndex((chunk, i) => chunk.b === figure.book && docs[i].searchable &&
        chunk.t.includes(`Figure ${figure.number}:`));
      return at >= 0 ? [at] : [];
    });
  }

  function compileScope(data) {
    return (data.topics || []).map(topic => {
      const patterns = {};
      for (const [book, values] of Object.entries(topic.section_patterns || {})) {
        patterns[book] = values.map(value => new RegExp(value, "i"));
      }
      return { ...topic, patterns };
    });
  }

  function topicMatchesSection(topic, chunk) {
    return (topic.patterns[chunk.b] || []).some(re => re.test(chunk.s || ""));
  }

  function classify(query) {
    const q = normalizeText(query);
    const matches = compiledTopics.map(topic => {
      const terms = (topic.query_terms || []).map(normalizeText);
      const hits = terms.filter(term => term && q.includes(term));
      const score = hits.reduce((sum, term) => sum + Math.max(1, term.length / 5), 0);
      return { topic, hits, score };
    }).filter(result => result.score > 0)
      .sort((a, b) => b.score - a.score);

    const strongest = matches.length ? matches[0].score : 0;
    return matches.filter(match => match.score === strongest).map(({ topic, hits, score }) => ({
      id: topic.id,
      label: topic.label,
      status: topic.status,
      retrievalEnabled: Boolean(topic.retrieval_enabled),
      matchedTerms: hits,
      score,
      textbookCoverage: topic.textbook_coverage || "available",
      coverageNote: topic.coverage_note || ""
    }));
  }

  // loadFile(name) returns a course file as parsed JSON, wherever that course keeps it.
  async function init(course, loadFile) {
    ready = false;
    df = new Map();
    useCourse(course);
    const [data, scopeData] = await Promise.all([loadFile("textbook_chunks.json"), loadFile("course_scope.json")]);
    scope = scopeData;
    // Sections of a private book that a kind of question should find first, written as text patterns.
    SECTION_ROUTES = [...SECTION_ROUTES, ...(scope.routes || []).map(route => ({
      query: new RegExp(route.query),
      sections: Object.fromEntries(Object.entries(route.sections).map(([book, list]) => [book, list.map(pattern => new RegExp(pattern, "i"))]))
    }))];
    compiledTopics = compileScope(scope);
    chunks = Array.isArray(data.chunks) ? data.chunks : [];

    problems = buildProblemIndex(data.problems);
    figures = new Map((data.figures || []).filter(item => BOOKS[item.b]).map(item => [`${item.b}:${item.n}`,
      { id: `${item.b}:${item.n}`, book: item.b, number: item.n, caption: item.c, piece: item.i, width: item.w, height: item.h }]));
    for (const chunk of chunks) {
      for (const [, number] of (chunk.t || "").matchAll(/^Figure (\d+\.\d+):/gm)) {
        const figure = figures.get(`${chunk.b}:${number}`);
        if (figure) figure.section = chunk.s;
      }
    }
    let total = 0;
    docs = chunks.map(chunk => {
      const tf = new Map();
      for (const word of tokenize(plainText(chunk.t) + " " + (chunk.s || ""))) {
        tf.set(word, (tf.get(word) || 0) + 1);
      }
      let len = 0;
      for (const value of tf.values()) len += value;
      total += len;
      for (const word of tf.keys()) df.set(word, (df.get(word) || 0) + 1);
      const exerciseHeading = isProblemTitle(chunk) || /(?:repeat problem|^\d+\.\d+\s+(?:determine|derive|write|consider|figure|given)\b)/i.test(chunk.s || "");
      const topicIds = exerciseHeading
        ? []
        : compiledTopics.filter(topic => topicMatchesSection(topic, chunk)).map(topic => topic.id);
      const nonContentSection = /^(?:front matter|contents|index|references|bibliography|(?:chapter \d+ )?further reading)$/i.test((chunk.s || "").trim());
      return {
        tf,
        len,
        titleTokens: new Set(tokenize(`${chunk.s || ""} ${/^\[Part of Section ([^\]\n]+)\]/.exec(chunk.t || "")?.[1] || ""}`)),
        topicIds,
        searchable: !exerciseHeading && !nonContentSection
      };
    });
    avgdl = docs.length ? total / docs.length : 0;
    courseVocabulary = [...new Set([
      ...Object.keys(SYN),
      ...compiledTopics.flatMap(topic => (topic.query_terms || []).flatMap(tokenize)),
      ...docs.flatMap(doc => doc.searchable ? [...doc.titleTokens] : [])
    ])].filter(word => word.length >= 5);
    ready = true;
    console.log(`TychoRAG: indexed ${chunks.length} chunks using ${scope.authority}`);
  }

  function retrieve(rawQuery, k = 4, minScore = 4.5) {
    // "Problem 12.7" must not pull in Section 12.7: search with what the problem asks instead.
    const problem = ready ? findProblem(rawQuery) : null;
    const query = problem ? `${String(rawQuery).replace(PROBLEM_REFERENCE, " ")}\n${problem.text}` : rawQuery;
    const classification = classify(query);
    const emphasizedTopics = classification.filter(x => x.status === "core");
    const initialCoverage = emphasizedTopics.length ? "syllabus_emphasis"
      : classification.length ? "textbook_supported" : "unclassified";
    const base = {
      context: "",
      sections: [],
      figures: [],
      scopeTopics: classification,
      coverageLevel: initialCoverage,
      coverageNote: emphasizedTopics.length
        ? "This question matches a broad syllabus emphasis area; the syllabus is not treated as an exhaustive topic list."
        : classification.length
          ? "This topic is available for learning even though the syllabus may not emphasize it."
          : "No exact syllabus mapping was required."
    };
    if (!ready) return base;
    if (classification.length && classification.every(item => item.textbookCoverage === "not_identified")) {
      return {
        ...base,
        coverageNote: "This is a supported course topic, but no clearly identified source section exists in the supplied material."
      };
    }

    const normalizedQuery = `${normalizeText(query)} ${searchTokens(query).join(" ")}`;
    const queryTokens = searchTokens(query);
    const expanded = new Set(queryTokens);
    for (const word of queryTokens) (SYN[word] || []).forEach(extra => expanded.add(extra));
    const named = [...new Set([...namedFigureChunks(rawQuery), ...namedSections(query)])];
    if (expanded.size === 0 && !named.length) return base;

    const scored = [];
    const k1 = 1.5;
    const b = 0.75;
    const N = docs.length;
    const wantedBook = chunks.some(chunk => BOOKS[chunk.b]?.primary) ? askedBook(rawQuery) : "";
    const matchedTopicIds = new Set(classification.map(item => item.id));
    for (let i = 0; i < N; i++) {
      const doc = docs[i];
      if (!doc.searchable) continue;
      let score = 0;
      let matchedHits = 0;
      for (const word of expanded) {
        const frequency = doc.tf.get(word);
        if (!frequency) continue;
        const n = df.get(word) || 0;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        const original = queryTokens.includes(word);
        matchedHits++;
        const expansionWeight = original ? 1 : 0.45;
        const titleBoost = doc.titleTokens.has(word) ? 1.8 : 1;
        score += expansionWeight * titleBoost * idf * frequency * (k1 + 1) /
          (frequency + k1 * (1 - b + b * doc.len / avgdl));
      }
      for (const route of SECTION_ROUTES) {
        if (!route.query.test(normalizedQuery)) continue;
        const chunk = chunks[i];
        if ((route.sections[chunk.b] || []).some(re => re.test(chunk.s || ""))) score *= 2.5;
      }
      // Syllabus mappings are a modest relevance hint, never an allowlist.
      if (matchedTopicIds.size && doc.topicIds.some(id => matchedTopicIds.has(id))) score *= 1.35;
      // The instructor's own book leads where several books cover the same thing, unless the student names one.
      if (BOOKS[chunks[i].b]?.primary && !wantedBook) score *= 1.3;
      if (wantedBook && chunks[i].b === wantedBook) score *= 1.3;
      if (matchedHits > 0 && score > 0) scored.push([score, i]);
    }

    scored.sort((a, b2) => b2[0] - a[0]);
    // A section the student names comes first, best-matching parts of it before the rest.
    const scoreOf = new Map(scored.map(([score, i]) => [i, score]));
    const namedTop = named
      .map(i => [scoreOf.get(i) || 0, i])
      .sort((a, b2) => b2[0] - a[0] || a[1] - b2[1])
      .slice(0, Math.max(1, k - 1));
    const namedIds = new Set(namedTop.map(([, i]) => i));
    const top = [
      ...namedTop,
      ...scored.filter(([score, i]) => score >= minScore && !namedIds.has(i))
    ].slice(0, k);
    if (top.length === 0) return base;

    const sections = [];
    const seen = new Set();
    const parts = top.map(([, index]) => {
      const chunk = chunks[index];
      const book = BOOKS[chunk.b]?.name || chunk.b || "Course text";
      const page = chunk.p ? ` (p. ${chunk.p})` : "";
      const unnumbered = BOOKS[chunk.b]?.primary && !/^\d/.test(chunk.s);   // "Module 4 Summary"
      const citation = `${book}${unnumbered ? ", " : " §"}${chunk.s}${page}`;
      const citationKey = `${book}|${chunk.s}`;
      if (!seen.has(citationKey)) {
        seen.add(citationKey);
        sections.push(citation);
      }
      return `--- ${book}, ${unnumbered ? "" : "Section "}${chunk.s}${page} ---\n${chunk.t}`;
    });

    // What the student asked to see first, then the figures these excerpts show or mention.
    const shown = new Map(figuresNamed(rawQuery).map(figure => [figure.id, figure]));
    for (const [, index] of top) {
      for (const figure of figuresNamed(chunks[index].t, [chunks[index].b])) shown.set(figure.id, figure);
    }
    // Then the other figures of the same sections, whose captions may be in a part that was not retrieved.
    for (const [, index] of top) {
      for (const figure of figures.values()) {
        if (figure.book === chunks[index].b && figure.section === chunks[index].s) shown.set(figure.id, figure);
      }
    }

    const topicLabels = classification.map(x => x.label).join("; ");
    const coverageLevel = emphasizedTopics.length ? "syllabus_emphasis" : "textbook_supported";
    const relevanceLine = topicLabels
      ? `The query has a soft syllabus/topic match to: ${topicLabels}. `
      : "The query did not require an exact syllabus-topic match; these excerpts were retrieved from the full course textbook corpus. ";
    const context = "\n\n== COURSE TEXTBOOK EXCERPTS ==\n" +
      relevanceLine +
      "The syllabus is broad and non-exhaustive, so topic mappings are relevance hints rather than content boundaries. " +
      "Use the retrieved excerpts as textbook grounding, cite the book and section, and paraphrase rather than quoting long passages.\n\n" +
      parts.join("\n\n");

    return {
      context,
      sections,
      figures: [...shown.values()].slice(0, 8),
      scopeTopics: classification,
      coverageLevel,
      coverageNote: coverageLevel === "syllabus_emphasis"
        ? "This question matches a broad syllabus emphasis area; the syllabus is not treated as an exhaustive topic list."
        : "This question is supported by the supplied course textbooks; the broad syllabus is not treated as exhaustive."
    };
  }

  return {
    init,
    retrieve,
    findProblem,
    switchBook,
    searchTokens,
    figuresNamed,
    getFigure: id => figures.get(id) || null,
    bookName: id => BOOKS[id]?.name || "",
    hasTerm: word => df.has(word),
    classify,
    getScope: () => scope,
    isReady: () => ready
  };
})();
