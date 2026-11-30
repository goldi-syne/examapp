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
  const KEY_HEAD_RE = /^\s*(?:answer\s*key|answers?|key|उत्तर\s*कुंजी|उत्तरमाला|उत्तरसूची)\s*[:\-]?\s*$/i;

  // Option marker families (at line start). Each returns [full, marker, rest].
  const FAMILIES = {
    num: /^\s*\(\s*([1-8])\s*\)\s*(.*)$/,
    lower: /^\s*(?:\(\s*([a-h])\s*\)|([a-h])[\.\)])\s*(.*)$/,
    upper: /^\s*(?:\(\s*([A-H])\s*\)|([A-H])[\.\)])\s*(.*)$/,
    hindi: /^\s*(?:\(\s*([कखगघङ])\s*\)|([कखगघङ])[\.\)])\s*(.*)$/,
  };

  function matchOption(line, families) {
    for (const f of families) {
      const m = line.match(FAMILIES[f]);
      if (m) {
        const marker = m[1] || m[2];
        const rest = f === 'num' ? m[2] : m[3];
        return { idx: letterToIndex(marker), text: rest, family: f };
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
    { letters: '12345678', styles: ['paren'] },
    { letters: 'कखगघङ', styles: ['paren', 'close'] },
  ];
  const STYLE_RE = {
    paren: (l) => new RegExp('(^|\\s)\\(\\s*' + l + '\\s*\\)'),
    close: (l) => new RegExp('(^|\\s)' + l + '\\)'),
    dot: (l) => new RegExp('(^|\\s)' + l + '\\.\\s'),
  };

  // Split a line holding 2+ sequential option markers into one option per line.
  function splitInlineOptions(line) {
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
          const parts = [];
          let start = 0;
          for (const c of cuts) { if (c > start) parts.push(line.slice(start, c)); start = c; }
          parts.push(line.slice(start));
          return parts.map((p) => p.trim()).filter(Boolean).join('\n');
        }
      }
    }
    return line;
  }

  function normalise(text) {
    return text
      .replace(/\r/g, '')
      .replace(/\t/g, ' ')
      .replace(/[  -​]/g, ' ')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .split('\n')
      .map((l) => splitInlineOptions(l.replace(/ {2,}/g, ' ')))
      .join('\n');
  }

  // Remove page numbers, stray single letters (set codes) and repeated headers/footers.
  function stripPageJunk(lines) {
    const freq = {};
    for (const l of lines) { const t = l.trim(); if (t) freq[t] = (freq[t] || 0) + 1; }
    return lines.filter((l) => {
      const t = l.trim();
      if (!t) return false;
      if (/^\d{1,3}$/.test(t) || /^[A-Za-z]$/.test(t)) return false;
      if (/^P\.?T\.?O\.?$/i.test(t) || /ROUGH WORK|कच्च्या कामासाठी/i.test(t)) return false;
      if (freq[t] >= 4 && t.length < 120 && !matchOption(t, Object.keys(FAMILIES)) && !Q_RE.test(t)) return false;
      return true;
    });
  }

  // Pick the option style(s) the paper actually uses.
  function detectFamilies(lines) {
    const count = { num: 0, lower: 0, upper: 0, hindi: 0 };
    for (const l of lines) for (const f in FAMILIES) if (FAMILIES[f].test(l)) count[f]++;
    const max = Math.max(...Object.values(count));
    if (!max) return Object.keys(FAMILIES);
    return Object.keys(count).filter((f) => count[f] >= max * 0.35).sort((a, b) => count[b] - count[a]);
  }

  function parseAnswerKey(text) {
    const map = {};
    const re = /(\d{1,3})\s*[\.\)\-:–=]?\s*\(?\s*([a-hA-H1-8कखगघङ])\s*\)?(?![a-zA-Z0-9ऀ-ॿ])/g;
    let m;
    while ((m = re.exec(text))) map[parseInt(m[1], 10)] = letterToIndex(m[2]);
    return map;
  }

  function parseQuestions(rawText) {
    let lines = stripPageJunk(normalise(rawText).split('\n'));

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

    const push = () => { if (cur && cur.text.trim()) questions.push(cur); };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      // Answer line
      const am = line.match(ANS_RE);
      if (am && cur) {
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
        if (prevComplete && (last === null || (num > last && num <= last + 3))) {
          push();
          cur = { number: num, text: qm[3], options: [], answer: -1, explanation: '', style: families[0] };
          mode = 'q';
          continue;
        }
      }
      if (!cur) continue; // text before first question (instructions, title)

      const om = mode !== 'expl' ? matchOption(line, families) : null;

      // Options of the second-language block
      if (cur.alt) {
        if (om && om.idx === cur.alt.options.length) { cur.alt.options.push(om.text); mode = 'alt-opt'; continue; }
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

      // Script switches after the options (e.g. Marathi → English): same question, other language
      if (mode === 'opt' && cur.options.length >= 2) {
        const qs = script(cur.text), ls = script(line);
        if (qs && ls && qs !== ls) { cur.alt = { text: line, options: [] }; mode = 'alt-q'; continue; }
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

  const api = { parseQuestions };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.QuestionParser = api;
})(this);
