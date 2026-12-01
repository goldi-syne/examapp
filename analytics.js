/*
 * ExamPortal analytics — everything stays on the user's device (localStorage).
 *  - classify(q): tags a question with a GS subject (keyword based, English + Marathi/Hindi)
 *  - record(S): saves an attempt summary + wrong answers to the mistake notebook
 *  - resultHTML(S): subject table, time analysis, negative-marking analysis
 *  - progressHTML(): history, score trend chart, subject strengths, mistake notebook
 * Questions are only kept on the device for the user's own mistake notebook.
 */
(function (root) {
  const HISTORY_KEY = 'examportal.history';
  const MISTAKES_KEY = 'examportal.mistakes';
  const MAX_HISTORY = 200, MAX_MISTAKES = 400;

  /* ------------------------------------------------------------ subjects */
  const SUBJECTS = ['History', 'Geography', 'Polity', 'Economy', 'Science', 'Current Affairs', 'Maths', 'Reasoning'];
  const RULES = {
    History: /\b(congress session|british|governor[- ]general|viceroy|1857|revolt|movement|satyagraha|samaj|reformer|gandhi|tilak|phule|ambedkar|gokhale|mughal|maratha|shivaji|peshwa|dynasty|empire|ancient|medieval|freedom struggle|independence movement|nationalist|newspaper|uprising|lord [a-z]+)\b|ब्रिटिश|चळवळ|समाज|सुधारक|सत्याग्रह|पेशवे|मराठा|स्वातंत्र्य|उठाव|आंदोलन|आन्दोलन|अधिवेशन/i,
    Geography: /\b(rivers?|mountains?|plateau|rainfall|monsoon|climate|soils?|forests?|latitude|longitude|tropic|plains?|coast(al)?|lakes?|dams?|crops?|minerals?|hills?|peninsula|islands?|ocean|desert|winds?|earthquake|volcano|ramsar|districts? of|bamboo|wildlife|sanctuary|national park|irrigation|census)\b|नदी|नद्या|पर्वत|डोंगर|पठार|पाऊस|पर्जन्य|हवामान|मृदा|जंगल|वन|जिल्ह|किनार|धरण|खनिज|बेट|महासागर|अभयारण्य/i,
    Polity: /\b(constitution(al)?|articles? \d+|article|parliament|lok sabha|rajya sabha|president|vice[- ]president|governor|amendment|fundamental (rights|duties)|directive principles|schedule|supreme court|high court|judiciary|judges?|election|panchayat|gram sabha|citizenship|preamble|cag|comptroller|attorney|speaker|legislat\w*|ordinance|bill)\b|राज्यघटना|संविधान|अनुच्छेद|कलम|संसद|लोकसभा|राज्यसभा|राष्ट्रपती|राज्यपाल|घटनादुरुस्ती|मूलभूत|अनुसूची|न्यायालय|पंचायत|ग्रामसभा|नागरिकत्व|सरनामा|विधिमंडळ/i,
    Economy: /\b(gdp|gnp|ndp|inflation|deflation|cpi|wpi|banks?|banking|rbi|reserve bank|budget|tax(es|ation)?|gst|fiscal|monetary|repo|five[- ]year plan|poverty|unemployment|msme|economic survey|niti aayog|finance commission|subsid\w*|population policy|hdi|sdg|income|investment|export|import|agricultur\w*|market)\b|अर्थसंकल्प|चलनवाढ|बँक|कर\b|राजकोषीय|पंचवार्षिक|दारिद्र्य|बेरोजगारी|उत्पन्न|अर्थव्यवस्था|आर्थिक|गुंतवणूक|निर्यात|आयात/i,
    Science: /\b(atoms?|molecules?|chemical|acids?|alloy|elements?|compounds?|bonds?|cells?|blood|proteins?|vitamins?|disease|virus|bacteria|organs?|plants?|botanical|animals?|phylum|class(es)? of|light|refraction|current|voltage|resistance|power|energy|force|gravity|radioactive|enzymes?|hormones?|fungicide|pathogen|liver|kidney|taxonomy|ohm|watt|velocity|acceleration|magnet\w*)\b|अणू|रेणू|रासायनिक|आम्ल|संयुग|मूलद्रव्य|पेशी|रक्त|प्रथिन|जीवनसत्त्व|रोग|विषाणू|जीवाणू|वनस्पती|प्राणी|प्रकाश|विद्युत|ऊर्जा|गुरुत्व|किरण|संप्रेरक/i,
    'Current Affairs': /\b(202[3-9]|appointed|award(ed)?|prize|summit|recently|launched|mission|index|report|ranking|games|olympics?|commonwealth|world cup|exercise|chief justice|booker|nobel|bharat ratna|happiness)\b|नियुक्ती|पुरस्कार|नुकत|अलीकडे|अहवाल|क्रमवारी|स्पर्धा|युद्धसराव/i,
    Maths: /\b(ratio|average|percent(age)?|profit|loss|interest|speed|train|pipes?|tank|hcf|lcm|sum of|square root|simplify|solve|value of|workers?|toys?|mixture|litres?|liters?|km\/hr?|consecutive|numbers?|discount|cost price|selling price)\b|√|%|गुणोत्तर|सरासरी|टक्के|नफा|तोटा|व्याज|वेग|मसावि|लसावि|बेरीज|किंमत|मिश्रण|सोडवा/i,
    Reasoning: /\b(series|sequence|coded?|direction|north|south|east|west|relationship|brother|sister|father|mother|son|daughter|clock|calendar|syllogism|conclusions?|triangles?|figure|rank|seating|odd one|analogy|alphabet|siblings?|friends? play)\b|मालिका|दिशा|नाते|भाऊ|बहीण|घड्याळ|निष्कर्ष|आकृती|त्रिकोण|स्थान|सांकेतिक|विसंगत/i,
  };
  // When several subjects match, the more specific one wins
  const PRIORITY = ['Maths', 'Reasoning', 'Polity', 'Economy', 'Science', 'Geography', 'Current Affairs', 'History'];

  const RULES_G = Object.fromEntries(Object.entries(RULES).map(([k, re]) => [k, new RegExp(re.source, 'gi')]));

  // keyword evidence per subject for one question
  function evidence(q) {
    const text = [q.text, ...(q.options || []), q.alt ? q.alt.text : '', ...(q.alt ? q.alt.options : [])].join(' ');
    const ev = {};
    for (const s of PRIORITY) {
      let score = (text.match(RULES_G[s]) || []).length;
      if (s === 'Current Affairs' && /\b202[4-9]\b/.test(text)) score += 2; // very recent year = current affairs
      ev[s] = Math.min(score, 4);
    }
    return ev;
  }

  function classify(q) {
    const ev = evidence(q);
    let best = 'Other', bestScore = 0;
    for (const s of PRIORITY) if (ev[s] > bestScore) { best = s; bestScore = ev[s]; }
    return best;
  }

  // Whole-paper tagging: exam papers keep each subject in a continuous block, so find the
  // best labelling where changing subject costs a penalty (Viterbi). Strong evidence can
  // still switch for a single question, so mixed-order papers work too.
  function classifyPaper(questions) {
    const n = questions.length;
    if (!n) return [];
    const states = [...PRIORITY, 'Other'];
    const evs = questions.map(evidence);
    const emit = (i, s) => (s === 'Other' ? 0.4 : evs[i][s]);
    const SWITCH = 2.2;
    let prev = states.map((s) => emit(0, s));
    const back = [];
    for (let i = 1; i < n; i++) {
      const cur = [], bp = [];
      states.forEach((s, k) => {
        let best = -Infinity, arg = 0;
        prev.forEach((v, j) => { const val = v - (j === k ? 0 : SWITCH); if (val > best) { best = val; arg = j; } });
        cur.push(best + emit(i, s)); bp.push(arg);
      });
      back.push(bp); prev = cur;
    }
    let k = prev.indexOf(Math.max(...prev));
    const out = [states[k]];
    for (let i = n - 2; i >= 0; i--) { k = back[i][k]; out.unshift(states[k]); }
    return out;
  }

  /* ------------------------------------------------------------ storage */
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch (_) { return []; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } };

  function outcomeOf(S, i) {
    const r = S.responses[i], a = S.questions[i].answer;
    if (r < 0) return 'skipped';
    if (a < 0) return 'unscored';
    return r === a ? 'correct' : 'wrong';
  }

  function summarise(S) {
    const n = S.questions.length;
    const out = S.questions.map((_, i) => outcomeOf(S, i));
    const cnt = (o) => out.filter((x) => x === o).length;
    const correct = cnt('correct'), wrong = cnt('wrong'), skipped = cnt('skipped'), unscored = cnt('unscored');
    const scorable = S.questions.filter((q) => q.answer >= 0).length;
    const subjects = S.subjects || S.questions.map(classify);
    const bySubject = {};
    S.questions.forEach((q, i) => {
      const s = subjects[i];
      const b = (bySubject[s] = bySubject[s] || { total: 0, correct: 0, wrong: 0, skipped: 0, unscored: 0, time: 0, seen: 0 });
      const t = (S.qTime && S.qTime[i]) || 0;
      b.total++; b[out[i]]++; b.time += t; if (t > 0) b.seen++;
    });
    return {
      n, out, correct, wrong, skipped, unscored, scorable, subjects, bySubject,
      attempted: correct + wrong + unscored,
      score: +(correct * S.plus - wrong * S.minus).toFixed(2),
      max: +(scorable * S.plus).toFixed(2),
      took: Math.round(((S.finishedAt || Date.now()) - S.start) / 1000),
      qTime: S.qTime || S.questions.map(() => 0),
    };
  }

  // Save the attempt (once) and add wrong answers to the mistake notebook.
  function record(S) {
    if (S.recorded) return;
    const r = summarise(S);
    const history = load(HISTORY_KEY);
    history.push({
      id: S.start, name: S.name, date: S.finishedAt || Date.now(), n: r.n, practice: !!S.practice,
      correct: r.correct, wrong: r.wrong, skipped: r.skipped, unscored: r.unscored,
      scorable: r.scorable, score: r.score, max: r.max, took: r.took,
      plus: S.plus, minus: S.minus,
      bySubject: Object.fromEntries(Object.entries(r.bySubject).map(([k, v]) => [k, { total: v.total, correct: v.correct, wrong: v.wrong, skipped: v.skipped, unscored: v.unscored, time: Math.round(v.time / 1000) }])),
    });
    store(HISTORY_KEY, history.slice(-MAX_HISTORY));

    const keyOf = (q) => (q.text + '|' + q.options.join('|')).slice(0, 300);
    let mistakes = load(MISTAKES_KEY);
    // answered correctly while practising the notebook → mastered, remove it
    if (S.mistakePractice) {
      const mastered = new Set(S.questions.filter((_, i) => r.out[i] === 'correct').map(keyOf));
      mistakes = mistakes.filter((m) => !mastered.has(m.key));
    }
    const seen = new Set(mistakes.map((m) => m.key));
    S.questions.forEach((q, i) => {
      if (r.out[i] !== 'wrong') return;
      const key = keyOf(q);
      if (seen.has(key)) return;
      seen.add(key);
      mistakes.push({ key, added: Date.now(), paper: S.name, subject: r.subjects[i], your: S.responses[i], q });
    });
    // keep the newest; if storage is full, drop the oldest until it fits
    let list = mistakes.slice(-MAX_MISTAKES);
    while (list.length && !store(MISTAKES_KEY, list)) list = list.slice(Math.ceil(list.length / 4));
    S.recorded = true;
  }

  /* ------------------------------------------------------------ helpers */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const secs = (ms) => Math.round(ms / 1000);
  const fmtSec = (s) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const fmtDate = (t) => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

  /* ------------------------------------------------------------ result page */
  function resultHTML(S) {
    const r = summarise(S);
    const hasKey = r.scorable > 0;
    const subjects = Object.keys(r.bySubject).sort((a, b) => SUBJECTS.indexOf(a) - SUBJECTS.indexOf(b) || (a === 'Other') - (b === 'Other'));

    // Subject table
    const rows = subjects.map((s) => {
      const b = r.bySubject[s];
      const att = b.correct + b.wrong;
      const acc = pct(b.correct, att);
      const marks = +(b.correct * S.plus - b.wrong * S.minus).toFixed(2);
      return `<tr>
        <td>${esc(s)}</td><td class="num">${b.total}</td>
        ${hasKey ? `<td class="num">${b.correct}</td><td class="num">${b.wrong}</td>` : `<td class="num">${b.total - b.skipped}</td>`}
        <td class="num">${b.skipped}</td>
        ${hasKey ? `<td class="num">${att ? acc + '%' : '–'}</td><td class="num">${marks}</td>` : ''}
        <td class="num">${b.seen ? fmtSec(Math.round(b.time / 1000 / b.seen)) : '–'}</td>
      </tr>`;
    }).join('');
    const subjectTable = `<div class="an-card full">
      <h3>Subject-wise</h3>
      <div class="table-wrap"><table class="an-table">
        <thead><tr><th>Subject</th><th class="num">Qs</th>
          ${hasKey ? '<th class="num">Correct</th><th class="num">Wrong</th>' : '<th class="num">Attempted</th>'}
          <th class="num">Skipped</th>${hasKey ? '<th class="num">Accuracy</th><th class="num">Marks</th>' : ''}
          <th class="num">Avg time</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <p class="muted small">Subjects are detected automatically from the question text.</p>
    </div>`;

    // Time analysis
    const times = r.qTime.map(secs);
    const totalQ = times.reduce((a, b) => a + b, 0);
    const target = S.end ? Math.round((S.end - S.start) / 1000 / r.n) : null;
    const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0);
    const tCorrect = avg(times.filter((_, i) => r.out[i] === 'correct'));
    const tWrong = avg(times.filter((_, i) => r.out[i] === 'wrong'));
    const slow = times.map((t, i) => ({ t, i })).filter((x) => x.t > 0).sort((a, b) => b.t - a.t).slice(0, 5);
    const overTarget = target ? times.filter((t) => t > target * 2).length : 0;
    const timeCard = `<div class="an-card">
      <h3>Time</h3>
      <div class="an-stats">
        <div><span class="v">${fmtSec(avg(times.filter((t) => t > 0)))}</span><span class="l">avg per question seen</span></div>
        ${target ? `<div><span class="v">${fmtSec(target)}</span><span class="l">time available per question</span></div>` : ''}
        ${hasKey && tCorrect ? `<div><span class="v">${fmtSec(tCorrect)}</span><span class="l">avg on correct</span></div>` : ''}
        ${hasKey && tWrong ? `<div><span class="v">${fmtSec(tWrong)}</span><span class="l">avg on wrong</span></div>` : ''}
      </div>
      ${slow.length ? `<p class="small">Slowest questions: ${slow.map((x) => `<button class="chip-link" data-goto="${x.i}">Q${x.i + 1} · ${fmtSec(x.t)}</button>`).join(' ')}</p>` : ''}
      ${overTarget ? `<p class="small tip">⏱ ${overTarget} question(s) took more than double the time available per question. In the real exam, skip and come back.</p>` : ''}
      ${!totalQ ? '<p class="muted small">No time data for this attempt.</p>' : ''}
    </div>`;

    // Negative marking analysis
    let negCard = '';
    if (hasKey) {
      const lost = +(r.wrong * S.minus).toFixed(2);
      const ifSkipped = +(r.correct * S.plus).toFixed(2);
      const breakEven = S.plus + S.minus ? Math.round((S.minus / (S.plus + S.minus)) * 100) : 0;
      const acc = pct(r.correct, r.correct + r.wrong);
      negCard = `<div class="an-card">
        <h3>Negative marking</h3>
        <div class="an-stats">
          <div><span class="v">−${lost}</span><span class="l">marks lost on ${r.wrong} wrong answer(s)</span></div>
          <div><span class="v">${ifSkipped}</span><span class="l">score if wrong ones were skipped</span></div>
          <div><span class="v">${acc}%</span><span class="l">your accuracy</span></div>
        </div>
        ${S.minus > 0 ? `<p class="small tip">${acc >= breakEven + 15
          ? '✅ Your attempts are accurate — attempting more questions should raise your score.'
          : acc >= breakEven
            ? '⚠️ Guessing is close to break-even for you. Attempt only when you can eliminate at least two options.'
            : '❌ Wrong answers are costing more than they gain. Attempt fewer questions, only those you are sure about.'}
          (Guessing pays off only above ${breakEven}% accuracy with +${S.plus}/−${S.minus}.)</p>` : ''}
      </div>`;
    }

    // Practice buttons
    const wrongN = r.wrong, skipN = r.skipped;
    const practice = `<div class="row gap wrap an-actions">
      ${wrongN ? `<button class="btn" data-practice="wrong">↻ Practise ${wrongN} wrong</button>` : ''}
      ${wrongN + skipN ? `<button class="btn" data-practice="wrong-skipped">↻ Practise wrong + not attempted (${wrongN + skipN})</button>` : ''}
      ${!hasKey ? '<p class="muted small">Add the correct answers on the review screen before starting to get scores, accuracy and the mistake notebook.</p>' : ''}
    </div>`;

    return `<h2>Analysis</h2>${practice}<div class="an-grid">${subjectTable}${timeCard}${negCard}</div>`;
  }

  /* ------------------------------------------------------------ progress page */
  function trendChart(history) {
    // single series: score % per attempt (only attempts with an answer key)
    const pts = history.filter((h) => h.max > 0 && !h.practice).slice(-30).map((h) => ({ h, v: Math.max(0, pct(h.score, h.max)) }));
    if (pts.length < 2) return '<p class="muted small">Take at least two scored tests to see your trend.</p>';
    const W = 640, H = 220, L = 36, R = 12, T = 12, B = 28;
    const x = (i) => L + (i * (W - L - R)) / (pts.length - 1);
    const y = (v) => T + ((100 - v) * (H - T - B)) / 100;
    const grid = [0, 25, 50, 75, 100].map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${v}%</text>`).join('');
    const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
    const last = pts[pts.length - 1];
    const dots = pts.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.v)}" r="4" class="dot"/>
      <rect x="${x(i) - 14}" y="${T}" width="28" height="${H - T - B}" class="hit" data-tip="${esc(p.h.name)} · ${fmtDate(p.h.date)} · ${p.h.score}/${p.h.max} (${p.v}%)"/>`).join('');
    return `<div class="chart-wrap">
      <svg viewBox="0 0 ${W} ${H}" class="trend" role="img" aria-label="Score percentage over your last ${pts.length} scored tests">
        ${grid}
        <path d="${path}" class="line"/>
        ${dots}
        <text x="${x(pts.length - 1)}" y="${y(last.v) - 10}" class="label" text-anchor="end">${last.v}%</text>
        <text x="${L}" y="${H - 6}" class="axis">older</text><text x="${W - R}" y="${H - 6}" class="axis" text-anchor="end">latest</text>
      </svg>
      <div class="chart-tip hidden"></div>
    </div>`;
  }

  function subjectBars(history) {
    const agg = {};
    for (const h of history) for (const [s, b] of Object.entries(h.bySubject || {})) {
      const a = (agg[s] = agg[s] || { correct: 0, wrong: 0, total: 0 });
      a.correct += b.correct; a.wrong += b.wrong; a.total += b.total;
    }
    const list = Object.entries(agg).filter(([, a]) => a.correct + a.wrong > 0)
      .map(([s, a]) => ({ s, acc: pct(a.correct, a.correct + a.wrong), n: a.correct + a.wrong }))
      .sort((a, b) => a.acc - b.acc);
    if (!list.length) return '<p class="muted small">Subject strengths appear after a scored test.</p>';
    return `<div class="bars">${list.map((b) => `
      <div class="bar-row" title="${esc(b.s)}: ${b.acc}% accuracy over ${b.n} attempted questions">
        <span class="bar-label">${esc(b.s)}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${Math.max(b.acc, 1)}%"></span></span>
        <span class="bar-val">${b.acc}%</span>
      </div>`).join('')}</div>
      <p class="muted small">Accuracy on attempted questions across all scored tests · weakest first.</p>`;
  }

  function progressHTML(filter) {
    const history = load(HISTORY_KEY).slice().reverse();
    const mistakes = load(MISTAKES_KEY).slice().reverse();
    const tests = history.filter((h) => !h.practice);
    const scored = tests.filter((h) => h.max > 0); // practice sets don't count towards averages
    const totalQ = history.reduce((a, h) => a + h.n, 0);
    const avgPct = scored.length ? Math.round(scored.reduce((a, h) => a + Math.max(0, pct(h.score, h.max)), 0) / scored.length) : null;
    const best = scored.length ? Math.max(...scored.map((h) => pct(h.score, h.max))) : null;
    const att = scored.reduce((a, h) => a + h.correct + h.wrong, 0);
    const acc = att ? pct(scored.reduce((a, h) => a + h.correct, 0), att) : null;

    if (!history.length) {
      return `<div class="an-card empty"><h3>No tests yet</h3><p>Take a test and your scores, subject strengths and mistakes will appear here. Everything stays on this device.</p></div>`;
    }

    const tile = (v, l) => `<div class="rc"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    const tiles = `<div class="result-cards">
      ${tile(tests.length, 'Tests taken')}${tile(totalQ, 'Questions practised')}
      ${tile(avgPct !== null ? avgPct + '%' : '–', 'Average score')}${tile(best !== null ? best + '%' : '–', 'Best score')}
      ${tile(acc !== null ? acc + '%' : '–', 'Accuracy')}${tile(mistakes.length, 'In mistake notebook')}
    </div>`;

    const rowsHist = history.map((h) => `<tr>
      <td>${fmtDate(h.date)}</td><td>${esc(h.name)}${h.practice ? ' <span class="badge skipped">practice</span>' : ''}</td>
      <td class="num">${h.max ? `${h.score}/${h.max}` : `${h.n - h.skipped}/${h.n} attempted`}</td>
      <td class="num">${h.correct + h.wrong ? pct(h.correct, h.correct + h.wrong) + '%' : '–'}</td>
      <td class="num">${fmtSec(h.took)}</td>
      <td><button class="btn danger-link" data-del-attempt="${h.id}" title="Delete this attempt">✕</button></td></tr>`).join('');

    const subjects = [...new Set(mistakes.map((m) => m.subject))];
    const shown = filter && filter !== 'all' ? mistakes.filter((m) => m.subject === filter) : mistakes;
    const mistakeList = shown.slice(0, 50).map((m) => {
      const q = m.q;
      const lab = (j) => (q.style === 'num' ? j + 1 : q.style === 'hindi' ? 'कखगघङ'[j] : q.style === 'lower' ? 'abcdefgh'[j] : 'ABCDEFGH'[j]);
      return `<div class="rq wrong">
        <div class="row gap"><span class="badge wrong">${esc(m.subject)}</span><span class="muted small">${esc(m.paper)} · ${fmtDate(m.added)}</span>
          <button class="btn danger-link push-right" data-del-mistake="${esc(m.key)}">Remove</button></div>
        <div class="pq-text">${esc(q.text)}</div>
        ${q.alt ? `<div class="pq-text pq-alt">${esc(q.alt.text)}</div>` : ''}
        <ul class="plain">${q.options.map((o, j) => `<li class="${j === q.answer ? 'is-correct' : j === m.your ? 'is-wrong' : ''}">(${lab(j)}) ${esc(o)}${q.alt && q.alt.options[j] !== o ? ` <span class="pq-alt">/ ${esc(q.alt.options[j])}</span>` : ''}${j === m.your ? ' <em class="small">(your answer)</em>' : ''}</li>`).join('')}</ul>
        ${q.explanation ? `<div class="expl"><strong>Explanation:</strong> ${esc(q.explanation)}</div>` : ''}
      </div>`;
    }).join('');

    return `${tiles}
      <div class="an-grid">
        <div class="an-card wide"><h3>Score trend</h3>${trendChart(history.slice().reverse())}</div>
        <div class="an-card"><h3>Subject strengths</h3>${subjectBars(history)}</div>
      </div>
      <div class="an-card">
        <h3>All attempts</h3>
        <div class="table-wrap"><table class="an-table"><thead><tr><th>Date</th><th>Paper</th><th class="num">Score</th><th class="num">Accuracy</th><th class="num">Time</th><th></th></tr></thead><tbody>${rowsHist}</tbody></table></div>
      </div>
      <div class="an-card">
        <div class="review-head"><h3>Mistake notebook (${mistakes.length})</h3>
          ${mistakes.length ? `<button class="btn primary" data-practice-mistakes="${esc(filter || 'all')}">↻ Practise ${Math.min(shown.length, 50)} mistakes</button>` : ''}</div>
        ${subjects.length > 1 ? `<div class="row gap wrap">${['all', ...subjects].map((s) => `<button class="chip ${s === (filter || 'all') ? 'active' : ''}" data-mfilter="${esc(s)}">${s === 'all' ? 'All' : esc(s)}</button>`).join('')}</div>` : ''}
        ${mistakeList || '<p class="muted small">Wrong answers from scored tests are saved here automatically.</p>'}
        ${shown.length > 50 ? `<p class="muted small">Showing the latest 50 of ${shown.length}.</p>` : ''}
      </div>
      <p class="muted small center">All progress is stored only in this browser on this device. <button class="btn danger-link" data-clear-all>Clear all progress</button></p>`;
  }

  // Hover tooltip for the trend chart (and keyboard-free fallback via title on bars)
  function wireChart(container) {
    container.querySelectorAll('.chart-wrap').forEach((wrap) => {
      const tip = wrap.querySelector('.chart-tip');
      wrap.addEventListener('mousemove', (e) => {
        const t = e.target.closest('.hit');
        if (!t) { tip.classList.add('hidden'); return; }
        tip.textContent = t.dataset.tip;
        const box = wrap.getBoundingClientRect();
        tip.classList.remove('hidden');
        const x = e.clientX - box.left;
        // keep the tooltip inside the chart: flip to the left of the cursor near the right edge
        tip.style.left = (x + 12 + tip.offsetWidth > box.width ? Math.max(0, x - 12 - tip.offsetWidth) : x + 12) + 'px';
        tip.style.top = e.clientY - box.top - 36 + 'px';
        tip.classList.remove('hidden');
      });
      wrap.addEventListener('mouseleave', () => tip.classList.add('hidden'));
    });
  }

  function mistakesFor(filter) {
    const list = load(MISTAKES_KEY).slice().reverse();
    return (filter && filter !== 'all' ? list.filter((m) => m.subject === filter) : list).slice(0, 50).map((m) => m.q);
  }
  function deleteAttempt(id) { store(HISTORY_KEY, load(HISTORY_KEY).filter((h) => String(h.id) !== String(id))); }
  function deleteMistake(key) { store(MISTAKES_KEY, load(MISTAKES_KEY).filter((m) => m.key !== key)); }
  function clearAll() { localStorage.removeItem(HISTORY_KEY); localStorage.removeItem(MISTAKES_KEY); }

  const api = { classify, classifyPaper, summarise, record, resultHTML, progressHTML, wireChart, mistakesFor, deleteAttempt, deleteMistake, clearAll, SUBJECTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Analytics = api;
})(this);
