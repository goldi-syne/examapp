/*
 * Question parser: turns raw text (from PDF / Word / TXT) into MCQ objects.
 *
 * Supported formats (mix & match):
 *   Questions : "1. ...", "1) ...", "Q1. ...", "Q.1 ...", "Question 1: ...", "प्रश्न 1."
 *   Options   : "(a) ...", "a) ...", "A. ...", "(A) ...", "(1) ...", "(क) ..."
 *               options may also be on one line: "(a) X (b) Y (c) Z (d) W"
 *               The paper's dominant option style is auto-detected, so statement
 *               labels like (a)/(अ) inside a question are not mistaken for options
 *               when the options are numbered (1)-(4) (MPSC style), and vice versa.
 *   Bilingual : Marathi/Hindi question + options followed by the English version
 *               (or the reverse) are merged into ONE question with `alt` language.
 *   Answer    : "Answer: b", "Ans. (c)", "Correct Answer: D", "उत्तर: ख"
 *   Explanation: "Explanation: ...", "Solution: ..."
 *   Answer key section at the end: "Answer Key" heading followed by
 *               "1. b  2. c  3-a  4 (d) ..."
 *   Repeated page headers/footers and page numbers are removed automatically.
 *
 * Each question: { number, text, options[], answer (-1 if unknown), explanation,
 *                  style: 'num'|'lower'|'upper'|'hindi', alt?: { text, options[] } }
 */
(function (root) {
  const Legacy = typeof module !== 'undefined' && module.exports
    ? require('./legacy-marathi.js')
    : root.LegacyMarathi;
  const HINDI = { 'क': 0, 'ख': 1, 'ग': 2, 'घ': 3, 'ङ': 4 };

  function letterToIndex(ch) {
    if (!ch) return -1;
    if (HINDI[ch] !== undefined) return HINDI[ch];
    if (/[1-9]/.test(ch)) return parseInt(ch, 10) - 1;
    const c = ch.toLowerCase();
    if (c >= 'a' && c <= 'h') return c.charCodeAt(0) - 97;
    return -1;
  }

  // "Q.4 text" / "Question 4: text" (separator optional) or "4. text" / "4) text"
  const Q_RE = /^\s*(?:(?:Q(?:ue(?:stion)?)?|प्रश्न)\s*\.?\s*(?:No\.?\s*)?(\d{1,3})\s*[\.\):\-]?|(\d{1,3})\s*[\.\):])\s*(.*)$/i;
  const ANS_RE = /^\s*(?:correct\s+)?(?:ans(?:wer)?|उत्तर|सही\s+उत्तर)\s*(?:is)?\s*[\.:\-–=]*\s*(?:option)?\s*\(?\s*([a-hA-H1-8कखगघङ])\s*\)?(?![a-zA-Zऀ-ॿ])/i;
  const EXPL_RE = /^\s*(?:explanation|solution|sol|व्याख्या|हल|स्पष्टीकरण)\s*[\.:\-–]\s*(.*)$/i;
  const INSTR_RE = /उमेदवार|उत्तरपत्रिक|प्रश्नपुस्तिक|परीक्षा[- ]?क्रमांक|बैठक क्रमांक|बॉलपेन|candidate|answer ?sheet|OMR|booklet|roll no|ball ?pen|instructions?|सूचना|निर्देश/i;
  const KEY_HEAD_RE = /^\s*(?:answer\s*key|answers?|key|उत्तर\s*कुंजी|उत्तरमाला|उत्तरसूची)\s*[:\-]?\s*$/i;

  // Option marker families (at line start). Each returns [full, marker, rest].
  const FAMILIES = {
    num: /^\s*(?:\(\s*([1-8])\s*\)|([1-8])\s*\))\s*(.*)$/,
    lower: /^\s*(?:\(\s*([a-h])\s*\)|([a-h])[\.\)])\s*(.*)$/,
    upper: /^\s*(?:\(\s*([A-H])\s*\)|([A-H])[\.\)])\s*(.*)$/,
    hindi: /^\s*(?:\(\s*([कखगघङ])\s*\)|([कखगघङ])[\.\)])\s*(.*)$/,
  };

  const markerFor = (family, j) =>
    family === 'num' ? String(j + 1) : family === 'upper' ? 'ABCDEFGH'[j] : family === 'hindi' ? 'कखगघङ'[j] : 'abcdefgh'[j];

  function matchOption(line, families) {
    for (const f of families) {
      const m = line.match(FAMILIES[f]);
      if (m) {
        return { idx: letterToIndex(m[1] || m[2]), text: m[3], family: f };
      }
    }
    return null;
  }

  // Which script dominates a piece of text: 'deva' (Marathi/Hindi), 'latin' or null
  function script(s) {
    const deva = (s.match(/[ऀ-ॿ]/g) || []).length;
    const latin = (s.match(/[A-Za-z]/g) || []).length;
    if (deva > latin && deva >= 3) return 'deva';
    if (latin > deva && latin >= 3) return 'latin';
    return null;
  }

  // Option markers that may appear several on one line: "(a) X (b) Y", "a) X b) Y", "A. X B. Y"
  const SEQS = [
    { letters: 'abcdefgh', styles: ['paren', 'close', 'dot'] },
    { letters: 'ABCDEFGH', styles: ['paren', 'close', 'dot'] },
    { letters: '12345678', styles: ['either', 'paren', 'close'] },
    { letters: 'कखगघङ', styles: ['paren', 'close'] },
  ];
  const STYLE_RE = {
    paren: (l) => new RegExp('(^|\\s)\\(\\s*' + l + '\\s*\\)'),
    either: (l) => new RegExp('(^|\\s)\\(?\\s*' + l + '\\s*\\)'), // "(1) x 2) y" mixed
    close: (l) => new RegExp('(^|\\s)' + l + '\\)'),
    dot: (l) => new RegExp('(^|\\s)' + l + '\\.\\s'),
  };

  // Split a line holding 2+ sequential option markers into one option per line.
  // Tries every marker style and keeps the best split, preferring one that starts the line
  // ("1) फक्त (a) 2) फक्त (b)" splits on 1) 2), not on (a) (b)).
  function splitInlineOptions(line) {
    let best = null, bestScore = 0;
    for (const { letters, styles } of SEQS) {
      for (const style of styles) for (let s = 0; s < letters.length - 1; s++) {
        const cuts = [];
        let pos = 0;
        for (const l of letters.slice(s)) {
          const m = STYLE_RE[style](l).exec(line.slice(pos));
          if (!m) break;
          const at = pos + m.index + m[1].length;
          cuts.push(at);
          pos = at + 1;
        }
        // a sequence starting mid-way (e.g. "(C) .. (D) ..") must begin the line
        if (cuts.length >= 2 && (s === 0 || cuts[0] === 0)) {
          const score = cuts.length + (cuts[0] === 0 ? 10 : 0);
          if (score > bestScore) { best = cuts; bestScore = score; }
        }
      }
    }
    if (!best) return line;
    const parts = [];
    let start = 0;
    for (const c of best) { if (c > start) parts.push(line.slice(start, c)); start = c; }
    parts.push(line.slice(start));
    return parts.map((p) => p.trim()).filter(Boolean).join('\n');
  }

  // Clean up → drop page junk → convert legacy-font Marathi → one option per line.
  // (Legacy conversion must not run on curly quotes etc., so quotes are normalised after it.)
  function normalise(text) {
    let lines = text
      .replace(/\r/g, '')
      .replace(/\t/g, ' ')
      .replace(/[  -​]/g, ' ')
      .split('\n')
      .map((l) => l.replace(/ {2,}/g, ' ').trim()
        // spaced-out question numbers from some PDFs: "1 0 ." / "1 0 0 ." → "10." / "100."
        .replace(/^(\d) (\d)(?: (\d))? ?([.)])(?=\s)/, (m, a, b, c, p) => a + b + (c || '') + p));
    lines = stripPageJunk(lines);
    if (Legacy) lines = Legacy.convertLines(lines);
    // OCR / Unicode papers may number with Devanagari digits: "१२." and "(३)" → "12." and "(3)"
    const dev = (t) => t.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966));
    return lines
      .map((l) => l.replace(/^[०-९]{1,3}(?=\s*[.)])/, dev).replace(/\(\s*[१-८]\s*\)/g, dev))
      .map((l) => splitInlineOptions(l.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')))
      .join('\n')
      .split('\n');
  }

  // Remove page numbers, stray single letters (set codes), rules and repeated headers/footers
  // (footers often contain the page number, so numbers are ignored when counting repeats).
  function stripPageJunk(lines) {
    const key = (t) => t.replace(/\d+/g, '#');
    const freq = {};
    for (const l of lines) { if (l) freq[key(l)] = (freq[key(l)] || 0) + 1; }
    return lines.filter((t) => {
      if (!t) return false;
      if (/^\d{1,3}$/.test(t) || /^[A-Za-z]$/.test(t) || /^[_\-–—=.·*\s]{4,}$/.test(t)) return false;
      if (/^(?:\(?\s*[a-dA-Dअबकड]\s*\)?\s*){3,}$/.test(t)) return false; // column header "(a) (b) (c) (d)"
      if (/^P\.?T\.?O\.?$/i.test(t) || /ROUGH WORK|कच्च्या कामासाठी/i.test(t)) return false;
      if (freq[key(t)] >= 4 && t.length < 140 && !matchOption(t, Object.keys(FAMILIES)) && !Q_RE.test(t)) return false;
      return true;
    });
  }

  // Pick the option style(s) the paper actually uses. Counted by the SECOND marker
  // ("(b)", "(2)", "(ख)") so Marathi statement labels (अ)(ब)(क)(ड) don't look like (क)(ख)(ग)(घ).
  function detectFamilies(lines) {
    const count = { num: 0, lower: 0, upper: 0, hindi: 0 };
    for (const l of lines) for (const f in FAMILIES) {
      const m = l.match(FAMILIES[f]);
      if (m && letterToIndex(m[1] || m[2]) === 1) count[f]++;
    }
    // Statements mistaken for options are moved back into the text later, so every style seen is allowed.
    const used = Object.keys(count).filter((f) => count[f] > 0).sort((a, b) => count[b] - count[a]);
    return used.length ? used : Object.keys(FAMILIES);
  }

  function parseAnswerKey(text) {
    const map = {};
    const re = /(\d{1,3})\s*[\.\)\-:–=]?\s*\(?\s*([a-hA-H1-8कखगघङ])\s*\)?(?![a-zA-Z0-9ऀ-ॿ])/g;
    let m;
    while ((m = re.exec(text))) map[parseInt(m[1], 10)] = letterToIndex(m[2]);
    return map;
  }

  function parseQuestions(rawText) {
    let lines = normalise(rawText).filter(Boolean);

    // Separate trailing "Answer Key" section
    let keyMap = {};
    const keyIdx = lines.findIndex((l) => KEY_HEAD_RE.test(l));
    if (keyIdx > 0) {
      keyMap = parseAnswerKey(lines.slice(keyIdx + 1).join('\n'));
      lines = lines.slice(0, keyIdx);
    }

    const families = detectFamilies(lines);
    const questions = [];
    let cur = null;
    let mode = 'q'; // q | opt | alt-q | alt-opt | expl | done
    let front = false, frontDone = false, frontMax = 0; // inside numbered cover-page instructions

    const push = () => { if (cur && cur.text.trim()) questions.push(cur); };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      // back-cover instructions after the last question
      if (cur && cur.options.length >= 2 && cur.number >= 10 && /^(?:सूचना|सुचना|महत्त्?वाच्या सूचना|instructions?)\b|^(?:सूचना|सुचना)\s*[-:–]/i.test(line)) break;

      // Answer line
      const am = line.match(ANS_RE);
      // a real answer line is short ("उत्तर: 2", "Ans. (c)"), not question text that
      // happens to start with "उत्तर 1 येते ..." — Devanagari needs a ":"/"-" separator
      const isAnswer = am && cur &&
        (line.length - am[0].length < 50 || EXPL_RE.test(line.slice(am[0].length).replace(/^[\s.\-:]+/, ''))) &&
        !/^\s*(?:उत्तर|सही\s+उत्तर)\s+[^:\-–=]/.test(line);
      if (isAnswer) {
        cur.answer = letterToIndex(am[1]);
        const rest = line.slice(am[0].length).replace(/^[\s\.\-:]+/, '');
        const ex = rest.match(EXPL_RE);
        if (ex) { cur.explanation = ex[1]; mode = 'expl'; } else mode = 'done';
        continue;
      }

      // Explanation
      const em = line.match(EXPL_RE);
      if (em && cur) { cur.explanation = em[1]; mode = 'expl'; continue; }

      // New question? Only when the previous one is complete (has options) and the
      // number follows on, so numbered statements inside a question are not mistaken.
      const qm = line.match(Q_RE);
      if (qm) {
        const num = parseInt(qm[1] || qm[2], 10);
        const last = cur ? cur.number : null;
        const prevComplete = !cur || cur.options.length >= 2;
        // "3) ..." may be option 3 (papers numbering both questions and options with N) )
        const om0 = cur ? matchOption(line, families) : null;
        const have = cur ? (cur.alt ? cur.alt.options.length : cur.options.length) : 0;
        const isOption = om0 && om0.idx === have && (have < 4 || num !== last + 1);
        // Numbered cover-page instructions ("1) सदर प्रश्नपुस्तिकेत ... 7) ...") are not questions.
        // Once spotted, everything is front matter until numbering starts again at 1.
        if (!front && !frontDone && !questions.length && cur && cur.options.length < 2 && INSTR_RE.test(cur.text)) front = true;
        if (front) {
          if (num === 1 && frontMax >= 2) { front = false; frontDone = true; } // the real question 1
          frontMax = Math.max(frontMax, num);
          cur = { number: num, text: qm[3], options: [], answer: -1, explanation: '', style: families[0] };
          mode = 'q';
          continue;
        }
        // Numbering restarts at 1 early on: what came before was front matter after all.
        // Also a second instruction block ("* OMR भरताना सूचना * 1. Roll No … 4.") before the real Q1.
        if (num === 1 && cur && !om0 && !questions.length && cur.options.length < 2 && INSTR_RE.test(cur.text)) {
          cur = { number: num, text: qm[3], options: [], answer: -1, explanation: '', style: families[0] };
          mode = 'q';
          continue;
        }
        if (num === 1 && last > 1 && !om0 && questions.length < 10 && cur.options.length >= 2) {
          questions.length = 0;
          cur = { number: num, text: qm[3], options: [], answer: -1, explanation: '', style: families[0] };
          mode = 'q';
          continue;
        }
        if (!isOption && prevComplete && (last === null || (num > last && num <= last + 3))) {
          push();
          cur = { number: num, text: qm[3], options: [], answer: -1, explanation: '', style: families[0] };
          mode = 'q';
          continue;
        }
      }
      if (!cur) continue; // text before first question (instructions, title)

      const om = mode !== 'expl' ? matchOption(line, families) : null;

      // Script switches after the options (e.g. Marathi → English): same question, other language.
      // Checked before option matching so English statements "(a) ..." right after the Marathi
      // options start the English block instead of replacing the options.
      if (!cur.alt && mode === 'opt' && cur.options.length >= 2 && !(om && om.idx === cur.options.length)) {
        const qs = script(cur.text), ls = script(line);
        if (qs && ls && qs !== ls) {
          cur.alt = { text: line, options: [] };
          mode = 'alt-q';
          continue;
        }
      }

      // A new marker run in a different style starts: what we took for options were
      // statements ("(a) ... (d)" then "1) ... 4)"), so move them back into the text.
      const target = cur.alt || cur;
      if (om && om.idx === 0 && target.options.length >= 2 && target.style && om.family !== target.style) {
        target.text += '\n' + target.options.map((o, j) => `(${markerFor(target.style, j)}) ${o}`).join('\n');
        target.options = [];
      }

      // Options of the second-language block
      if (cur.alt) {
        if (om && om.idx === cur.alt.options.length) {
          cur.alt.options.push(om.text);
          cur.alt.style = om.family;
          mode = 'alt-opt';
          continue;
        }
        if (mode === 'alt-opt') cur.alt.options[cur.alt.options.length - 1] += ' ' + line;
        else if (mode === 'expl') cur.explanation += ' ' + line;
        else cur.alt.text += '\n' + line;
        continue;
      }

      // Options of the main block
      if (om && om.idx === cur.options.length) {
        cur.options.push(om.text);
        cur.style = om.family;
        mode = 'opt';
        continue;
      }

      // Continuation line
      if (mode === 'expl') cur.explanation += ' ' + line;
      else if (mode === 'opt') cur.options[cur.options.length - 1] += ' ' + line;
      else if (mode === 'q') cur.text += '\n' + line;
    }
    push();

    // Apply answer key, clean up
    for (const q of questions) {
      if (q.answer < 0 && keyMap[q.number] !== undefined) q.answer = keyMap[q.number];
      q.text = q.text.trim();
      q.options = q.options.map((o) => o.trim());
      q.explanation = q.explanation.trim();
      if (q.answer >= q.options.length) q.answer = -1;
      if (q.alt) {
        q.alt.text = q.alt.text.trim();
        q.alt.options = q.alt.options.map((o) => o.trim());
        // drop a broken second-language block rather than show mismatched options
        if (q.alt.options.length !== q.options.length) delete q.alt;
      }
    }
    return questions;
  }

  // Exam rules printed on the cover page: duration, total marks, negative marking.
  // e.g. "वेळ : 1 (एक) तास", "एकूण गुण : 100", "प्रत्येक चुकीच्या उत्तरासाठी एक चतुर्थांश गुण वजा"
  function detectMeta(rawText) {
    const lines = normalise(rawText);
    const text = lines.join('\n');
    const meta = {};
    const t = text.match(/(?:वेळ|time|duration|कालावधी|समय)\s*[:…ः\-–]?\s*(\d+(?:\.\d+)?)\s*(?:\([^)]*\))?\s*(तास|घंटे?|hours?|hrs?|मिनिटे|मिनट|minutes?|mins?)/i);
    if (t) meta.minutes = Math.round(parseFloat(t[1]) * (/^(तास|घंट|hour|hr)/i.test(t[2]) ? 60 : 1));
    const m = text.match(/(?:एकूण गुण|total marks|max(?:imum)? marks|पूर्णांक|कुल अंक)\s*[:…ः\-–]?\s*(\d+)/i);
    if (m) meta.totalMarks = parseInt(m[1], 10);
    for (const l of lines) {
      if (!/वजा|negative|deduct|कपात|काटे|minus/i.test(l)) continue;
      // "प्रत्येक चार चुकीच्या उत्तरामागे एका प्रश्नाचे गुण वजा" = ¼ per wrong answer
      if (/चतुर्थांश|one[- ]fourth|1\s*\/\s*4|0?\.25|quarter|¼|(?:चार|4) चुकीच्या|(?:four|4) (?:wrong|incorrect)/i.test(l)) { meta.negative = 0.25; break; }
      if (/तृतीयांश|one[- ]third|1\s*\/\s*3|0?\.33|⅓|(?:तीन|3) चुकीच्या|(?:three|3) (?:wrong|incorrect)/i.test(l)) { meta.negative = 1 / 3; break; }
    }
    return meta;
  }

  /*
   * Reads a separately supplied answer key (pasted from WhatsApp, or a key file):
   *   "1-B 2-C 3-A", "1) 2  2) 4", "Q1: A", "1. (c)", table rows "1  B",
   *   Marathi/Hindi "१-ब", "1 - (क)", or a plain run "BCADBDAC..." / "2 3 1 4 ...".
   * Returns { map: {questionNumber: optionIndex}, found }.
   */
  function parseAnswerKeyText(rawText, total) {
    const text = String(rawText || '').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966));
    const hindi = /[खगघ]/.test(text); // क ख ग घ (Hindi) vs अ ब क ड (Marathi)
    const toIdx = (ch) => {
      if (/[1-4]/.test(ch)) return +ch - 1;
      if (/[a-d]/i.test(ch)) return ch.toLowerCase().charCodeAt(0) - 97;
      if (hindi) return 'कखगघ'.indexOf(ch);
      return 'अबकड'.indexOf(ch);
    };
    const map = {};
    // number, then a separator (or just a space before a letter/bracket), then the answer
    const re = /(?:^|[^\d])(?:Q\.?\s*)?(\d{1,3})\s*(?:[.):\-–=]+\s*|\s+(?=[A-Da-dअबकडखगघ(]))\(?\s*([A-Da-dअबकडखगघ1-4])\s*\)?(?=$|[^A-Za-z0-9ऀ-ॿ])/gmu;
    let m;
    while ((m = re.exec(text))) {
      const n = +m[1], idx = toIdx(m[2]);
      if (n >= 1 && idx >= 0 && (!total || n <= total + 5)) map[n] = idx;
      re.lastIndex = m.index + m[0].length - 1 > re.lastIndex ? m.index + m[0].length - 1 : re.lastIndex;
    }
    // plain run of answers in order: "BCAD BDAC ..." or "2 3 1 4 ..."
    if (total && Object.keys(map).length < total * 0.3) {
      const letters = text.replace(/\b\d{2,}\b/g, ' ').match(/[A-Da-dअबकडखगघ1-4]/g) || [];
      if (letters.length >= total * 0.8 && letters.length <= total * 1.1) {
        for (const k in map) delete map[k];
        letters.slice(0, total).forEach((ch, i) => { const idx = toIdx(ch); if (idx >= 0) map[i + 1] = idx; });
      }
    }
    return { map, found: Object.keys(map).length };
  }

  const api = { parseQuestions, detectMeta, parseAnswerKeyText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.QuestionParser = api;
})(this);
