/* ExamPortal – upload a paper, take it as a timed CBT exam, get results. */
(() => {
  const $ = (id) => document.getElementById(id);
  const STORE_KEY = 'examportal.session';
  const LETTERS = 'ABCDEFGH';

  // lib/pdf.worker.js is loaded as a plain <script> (sets window.pdfjsWorker), so pdf.js
  // runs in the page itself – this also works when index.html is opened from disk.

  // Option label in the paper's own style: 1 2 3 4 / a b c d / A B C D / क ख ग घ
  const label = (q, j) =>
    q.style === 'num' ? String(j + 1) :
    q.style === 'hindi' ? 'कखगघङ'[j] :
    q.style === 'lower' ? 'abcdefgh'[j] : LETTERS[j];
  const langName = (s) => (/[ऀ-ॿ]/.test(s) ? 'मराठी / हिंदी' : 'English');
  // Second-language option text, or '' when absent / identical (e.g. "iv iii i ii", "2100")
  const altOpt = (q, j) => (q.alt && q.alt.options[j] !== q.options[j] ? q.alt.options[j] : '');

  let selectedFiles = [];  // one document, or several photos of the pages
  let parsed = [];        // questions shown on preview screen
  let S = null;           // active exam session
  let timerHandle = null;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function show(screen) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    $('screen-' + screen).classList.add('active');
    window.scrollTo(0, 0);
  }

  /* ---------------- File reading ---------------- */
  // onProgress(message, fraction 0..1) – optional
  async function pdfToText(buf, onProgress = () => {}) {
    if (!window.pdfjsLib) throw new Error('PDF reader failed to load. Check your internet connection.');
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    const text = await pdfTextLayer(pdf);
    // scanned paper (pages are images): almost no text → read the pages with OCR
    if (text.replace(/\s/g, '').length < 40 * pdf.numPages) {
      return ocrPages(pdf.numPages, async (p) => {
        const page = await pdf.getPage(p);
        const viewport = page.getViewport({ scale: 2.2 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width; canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        page.cleanup();
        return canvas;
      }, onProgress, 'scanned page');
    }
    return text;
  }

  async function pdfTextLayer(pdf) {
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const { items } = await page.getTextContent();
      const rows = [];
      items.filter((it) => it.str !== undefined).forEach((it) => {
        const x = it.transform[4], y = it.transform[5];
        let row = rows.find((r) => Math.abs(r.y - y) < 3);
        if (!row) rows.push((row = { y, items: [] }));
        row.items.push({ x, w: it.width, s: it.str });
      });
      rows.sort((a, b) => b.y - a.y);
      const lines = rows.map((r) => {
        r.items.sort((a, b) => a.x - b.x);
        let line = '', end = null;
        for (const it of r.items) {
          if (end !== null && it.x - end > 1.5 && !line.endsWith(' ') && !it.s.startsWith(' ')) line += ' ';
          line += it.s;
          end = it.x + it.w;
        }
        return line;
      });
      pages.push(lines.join('\n'));
    }
    return pages.join('\n');
  }

  /* ---------------- OCR (scanned papers & photos) ----------------
     Tesseract.js runs inside the browser: the image never leaves the device. The engine and the
     Marathi + English language data (~6 MB) are downloaded from the CDN once, then cached. */
  const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
  const OCR_LANGS = 'mar+eng'; // the Marathi model also reads Hindi (same Devanagari script)
  let tesseractLoading = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    return (tesseractLoading = tesseractLoading || new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = TESSERACT_URL;
      s.onload = resolve;
      s.onerror = () => { tesseractLoading = null; reject(new Error('Could not download the OCR engine for scanned papers. Connect to the internet once and try again.')); };
      document.head.appendChild(s);
    }));
  }

  // getImage(n) → canvas / Blob for page n (1-based). Pages are read one at a time to save memory.
  async function ocrPages(count, getImage, onProgress, what = 'page', langs = OCR_LANGS) {
    onProgress('Downloading OCR engine (first time only)…', 0);
    await loadTesseract();
    let page = 1;
    const worker = await Tesseract.createWorker(langs, 1, {
      logger: (m) => {
        if (m.status === 'recognizing text') onProgress(`Reading ${what} ${page} of ${count} (OCR)… ${Math.round(m.progress * 100)}%`, (page - 1 + m.progress) / count);
        else if (/load|download|initializ/i.test(m.status)) onProgress('Preparing OCR (Marathi + English)…', 0);
      },
    });
    try {
      const out = [];
      for (; page <= count; page++) {
        onProgress(`Reading ${what} ${page} of ${count} (OCR)…`, (page - 1) / count);
        const { data } = await worker.recognize(await getImage(page));
        out.push(data.text);
      }
      onProgress('Done', 1);
      return out.join('\n');
    } finally {
      await worker.terminate();
    }
  }

  const isImage = (f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp|gif)$/i.test(f.name);

  async function fileToText(file, onProgress = () => {}) {
    const name = file.name.toLowerCase();
    if (isImage(file)) return ocrPages(1, () => file, onProgress, 'photo');
    if (name.endsWith('.pdf')) return pdfToText(await file.arrayBuffer(), onProgress);
    if (name.endsWith('.docx')) {
      if (!window.mammoth) throw new Error('Word reader failed to load. Check your internet connection.');
      const res = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      return res.value;
    }
    if (name.endsWith('.txt')) return file.text();
    if (name.endsWith('.doc')) throw new Error('Old .doc format is not supported. Open it in Word and "Save As" .docx or PDF.');
    throw new Error('Unsupported file type. Please upload a .pdf, .docx or .txt file.');
  }

  /* ---------------- Upload screen ---------------- */
  function setFile(files) {
    files = files ? [...files] : [];
    const err = $('upload-error');
    err.classList.add('hidden');
    if (files.length > 1 && !files.every(isImage)) {
      err.textContent = 'Select one PDF / Word file, or several photos of the pages — not both.';
      err.classList.remove('hidden');
      files = [];
    }
    // photos: keep page order by file name (camera names are timestamps)
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    selectedFiles = files;
    $('file-name').textContent = files.length > 1 ? `${files.length} photos selected (${files[0].name} … ${files[files.length - 1].name})` : files[0] ? files[0].name : '';
    $('btn-parse').disabled = !files.length;
    if (files[0] && !$('exam-name').value) $('exam-name').value = files[0].name.replace(/\.[^.]+$/, '');
  }

  $('file-input').addEventListener('change', (e) => setFile(e.target.files));
  const dz = $('dropzone');
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', (e) => e.dataTransfer.files.length && setFile(e.dataTransfer.files));

  $('btn-parse').addEventListener('click', async () => {
    const btn = $('btn-parse');
    const err = $('upload-error');
    err.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Reading paper…';
    const prog = $('parse-progress');
    let usedOcr = false;
    const onProgress = (msg, frac) => {
      usedOcr = true;
      prog.classList.remove('hidden');
      $('pp-text').textContent = msg;
      $('pp-fill').style.width = Math.round((frac || 0) * 100) + '%';
    };
    try {
      const files = selectedFiles;
      const text = files.length > 1
        ? await ocrPages(files.length, (n) => files[n - 1], onProgress, 'photo')
        : await fileToText(files[0], onProgress);
      if (!text.trim()) throw new Error('No text found in this file. If it is a photo, take it again in good light, straight on and in focus.');
      parsed = QuestionParser.parseQuestions(text);
      if (!parsed.length) throw new Error('Could not find any questions. Questions should be numbered (1. / Q1. / Q.1) with options (a) (b) (c) (d).' +
        (usedOcr ? ' For photos / scans: keep the whole page flat, bright and in focus.' : ''));
      applyPaperRules(QuestionParser.detectMeta(text), parsed.length);
      // fresh answer-key panel for this paper
      $('key-text').value = '';
      $('quick-grid').classList.add('hidden');
      const inPaper = parsed.filter((q) => q.answer >= 0).length;
      keyStatus(inPaper ? `✓ ${inPaper} answers found in the paper itself.` : 'No answers in this paper — add the key to get scores.', inPaper ? 'good' : '');
      renderPreview();
      show('preview');
    } catch (e) {
      err.textContent = e.message || String(e);
      err.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Convert to Exam →';
      prog.classList.add('hidden');
    }
  });

  /* ---------------- Exam presets ---------------- */
  // Standard patterns (as of 2026). Exam bodies change these — every value stays editable.
  const PRESETS = [
    { id: 'mpsc', name: 'MPSC Group B/C', min: 60, plus: 1, minus: 0.25, note: 'MPSC combined prelims: 100 Q · 1 hr · +1 · −¼' },
    { id: 'upsc', name: 'UPSC Prelims', min: 120, plus: 2, minus: 0.66, note: 'UPSC CSE prelims GS Paper I: 100 Q · 2 hr · +2 · −⅓' },
    { id: 'ssc', name: 'SSC CGL', min: 60, plus: 2, minus: 0.5, note: 'SSC CGL Tier 1: 100 Q · 1 hr · +2 · −0.5' },
    { id: 'ibps', name: 'IBPS PO', min: 60, plus: 1, minus: 0.25, note: 'IBPS PO prelims: 100 Q · 1 hr · +1 · −¼ (real exam also has sectional timers)' },
    { id: 'police', name: 'Police Bharti', min: 90, plus: 1, minus: 0, note: 'Maharashtra Police Bharti written test: 100 Q · 1.5 hr · +1 · no negative' },
    { id: 'talathi', name: 'Talathi', min: 120, plus: 2, minus: 0, note: 'Talathi Bharti: 100 Q · 2 hr · +2 · no negative' },
  ];
  const PRESET_KEY = 'examportal.preset';

  function renderPresets(active) {
    $('presets').innerHTML = [...PRESETS, { id: 'custom', name: 'Custom' }].map((p) =>
      `<button type="button" class="chip ${p.id === active ? 'active' : ''}" data-preset="${p.id}">${p.name}</button>`).join('');
    const p = PRESETS.find((x) => x.id === active);
    $('preset-note').textContent = p ? `${p.note}. Check the latest official notification — you can change any value below.` : 'Set the time and marking yourself.';
  }

  function applyPreset(id) {
    const p = PRESETS.find((x) => x.id === id);
    if (p) {
      $('dur-h').value = Math.floor(p.min / 60);
      $('dur-m').value = p.min % 60;
      $('marks-correct').value = p.plus;
      $('marks-wrong').value = p.minus;
    }
    try { localStorage.setItem(PRESET_KEY, id); } catch (_) {}
    renderPresets(id);
  }

  $('presets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (b) applyPreset(b.dataset.preset);
  });
  // editing a value by hand switches the pattern to Custom
  ['dur-h', 'dur-m', 'marks-correct', 'marks-wrong'].forEach((id) =>
    $(id).addEventListener('input', () => { try { localStorage.setItem(PRESET_KEY, 'custom'); } catch (_) {} renderPresets('custom'); }));
  // start with the pattern used last time (MPSC by default)
  applyPreset((() => { try { return localStorage.getItem(PRESET_KEY); } catch (_) { return null; } })() || 'mpsc');

  // Use the rules printed on the paper (time, total marks, negative marking) when found.
  let detectedNote = '';
  function applyPaperRules(meta, count) {
    const found = [];
    if (meta.minutes) {
      $('dur-h').value = Math.floor(meta.minutes / 60);
      $('dur-m').value = meta.minutes % 60;
      found.push(durationLabel());
    }
    if (meta.totalMarks && count) {
      $('marks-correct').value = +(meta.totalMarks / count).toFixed(2);
      found.push(`${meta.totalMarks} marks`);
    }
    if (meta.negative) {
      $('marks-wrong').value = +((+$('marks-correct').value || 1) * meta.negative).toFixed(2);
      found.push(`${meta.negative === 0.25 ? '¼' : '⅓'} negative marking`);
    }
    detectedNote = found.length ? `Read from the paper: ${found.join(', ')}. ` : '';
    if (found.length) renderPresets('custom'); // the paper's own rules replace the preset
  }

  /* ---------------- Preview screen ---------------- */
  function renderPreview() {
    renderPreviewSummary();
    renderPreviewList();
    if (!$('quick-grid').classList.contains('hidden')) renderQuickGrid();
  }

  // Summary + warnings only (cheap; used when an answer is picked so the list keeps its scroll)
  function renderPreviewSummary() {
    const withAns = parsed.filter((q) => q.answer >= 0).length;
    const bad = parsed.filter((q) => q.options.length < 2).length;
    $('preview-title').textContent = $('exam-name').value || 'Review questions';
    $('preview-summary').textContent =
      `${parsed.length} questions found · ${withAns} with answers · Duration ${durationLabel()} · ` +
      `+${$('marks-correct').value} / −${$('marks-wrong').value} per question. ${detectedNote}`;
    const warn = $('preview-warning');
    const msgs = [];
    if (bad) msgs.push(`${bad} question(s) have fewer than 2 options (highlighted). Remove them or fix the file.`);
    if (withAns < parsed.length) msgs.push(`${parsed.length - withAns} question(s) have no answer key, so they can't be scored. You can pick the correct answer below.`);
    warn.innerHTML = msgs.map(esc).join('<br>');
    warn.classList.toggle('hidden', !msgs.length);
    $('btn-start').disabled = !parsed.some((q) => q.options.length >= 2);
  }

  function renderPreviewList() {
    $('preview-list').innerHTML = parsed.map((q, i) => `
      <div class="pq ${q.options.length < 2 ? 'bad' : ''}">
        <div class="pq-top">
          <strong>Q${i + 1}.</strong>
          <button class="btn danger-link" data-del="${i}">Remove</button>
        </div>
        <div class="pq-text">${esc(q.text)}</div>
        ${q.alt ? `<div class="pq-text pq-alt">${esc(q.alt.text)}</div>` : ''}
        <ul class="plain">${q.options.map((o, j) => `<li class="${j === q.answer ? 'correct' : ''}">(${label(q, j)}) ${esc(o)}${altOpt(q, j) ? ` <span class="pq-alt">/ ${esc(altOpt(q, j))}</span>` : ''}</li>`).join('')}</ul>
        <label class="small">Correct answer:
          <select data-ans="${i}">
            <option value="-1">— not set —</option>
            ${q.options.map((_, j) => `<option value="${j}" ${j === q.answer ? 'selected' : ''}>${label(q, j)}</option>`).join('')}
          </select>
        </label>
      </div>`).join('');
    $('btn-start').disabled = !parsed.some((q) => q.options.length >= 2);
  }

  $('preview-list').addEventListener('click', (e) => {
    const i = e.target.dataset.del;
    if (i !== undefined) { parsed.splice(+i, 1); renderPreview(); }
  });
  $('preview-list').addEventListener('change', (e) => {
    const i = e.target.dataset.ans;
    if (i === undefined) return;
    parsed[+i].answer = +e.target.value;
    // highlight the chosen answer in this card only
    e.target.closest('.pq').querySelectorAll('ul.plain li').forEach((li, j) => li.classList.toggle('correct', j === parsed[+i].answer));
    renderPreviewSummary();
  });
  /* ---------------- Answer key: paste, file, quick grid ---------------- */
  function setAnswer(i, idx) {
    parsed[i].answer = idx;
    const card = $('preview-list').children[i];
    if (card) {
      card.querySelectorAll('ul.plain li').forEach((li, j) => li.classList.toggle('correct', j === idx));
      const sel = card.querySelector('select[data-ans]');
      if (sel) sel.value = String(idx);
    }
    const row = $('quick-grid').querySelector(`[data-qrow="${i}"]`);
    if (row) row.querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.opt === idx));
  }

  function applyKeyText(text, source) {
    const { map, found } = QuestionParser.parseAnswerKeyText(text, parsed.length);
    if (!found) {
      keyStatus(`Couldn't read any answers from the ${source}. Use a format like 1-B 2-C 3-A.`, 'bad');
      return;
    }
    // match by the paper's own question numbers (fall back to position)
    const byNumber = parsed.some((q) => map[q.number] !== undefined);
    let matched = 0;
    parsed.forEach((q, i) => {
      const idx = map[byNumber ? q.number : i + 1];
      if (idx !== undefined && idx < q.options.length) { setAnswer(i, idx); matched++; }
    });
    renderPreviewSummary();
    const total = parsed.filter((q) => q.answer >= 0).length;
    keyStatus(`✓ ${matched} answers applied from the ${source} · ${total} of ${parsed.length} questions now have answers` +
      (total < parsed.length ? ` (${parsed.length - total} missing)` : '') + '.', matched ? 'good' : 'bad');
  }

  function keyStatus(msg, kind) {
    const el = $('key-status');
    el.textContent = msg;
    el.className = 'key-status ' + (kind || '');
  }

  $('btn-key-apply').addEventListener('click', () => applyKeyText($('key-text').value, 'pasted key'));
  $('key-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    keyStatus('Reading key file…');
    try {
      if (isImage(f)) {
        // photo of a key: read it as English and as Marathi+English, keep the better reading
        // (the Marathi model sometimes reads a Latin "C" as "९")
        const reads = [];
        for (const langs of ['eng', OCR_LANGS]) reads.push(await ocrPages(1, () => f, (msg) => keyStatus(msg), 'key photo', langs));
        const score = (t) => QuestionParser.parseAnswerKeyText(t, parsed.length).found;
        applyKeyText(reads.reduce((a, b) => (score(b) > score(a) ? b : a)), 'key photo');
      } else applyKeyText(await fileToText(f, (msg) => keyStatus(msg)), 'key file');
    }
    catch (err) { keyStatus(err.message || String(err), 'bad'); }
    e.target.value = '';
  });

  function renderQuickGrid() {
    $('quick-grid').innerHTML = parsed.map((q, i) => `
      <div class="qrow" data-qrow="${i}"><span class="qn">${i + 1}</span>${q.options.map((_, j) =>
        `<button class="${q.answer === j ? 'on' : ''}" data-opt="${j}" title="Q${i + 1}: answer ${label(q, j)}">${label(q, j)}</button>`).join('')}</div>`).join('');
  }
  $('btn-quick').addEventListener('click', () => {
    const g = $('quick-grid');
    if (g.classList.contains('hidden')) renderQuickGrid();
    g.classList.toggle('hidden');
  });
  $('quick-grid').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-opt]');
    if (!b) return;
    const i = +b.closest('[data-qrow]').dataset.qrow, j = +b.dataset.opt;
    setAnswer(i, parsed[i].answer === j ? -1 : j); // tap again to clear
    renderPreviewSummary();
  });

  $('btn-back').addEventListener('click', () => show('upload'));
  $('btn-start').addEventListener('click', () => startExam(parsed));

  function durationMs() {
    const h = Math.max(0, +$('dur-h').value || 0);
    const m = Math.max(0, +$('dur-m').value || 0);
    return (h * 60 + m) * 60000;
  }
  function durationLabel() {
    const ms = durationMs();
    const h = Math.floor(ms / 3600000), m = Math.round((ms % 3600000) / 60000);
    return (h ? h + ' hr ' : '') + (m ? m + ' min' : '') || 'no limit';
  }

  /* ---------------- Exam ---------------- */
  // opts (for practice sets): { name, durMs, plus, minus, subjects, noShuffle }
  function startExam(questions, opts = {}) {
    let qs = questions.filter((q) => q.options.length >= 2).map((q) => ({ ...q }));
    // tag subjects in paper order (subjects come in blocks), before any shuffling
    let subjects = opts.subjects || Analytics.classifyPaper(qs);
    if ($('shuffle').checked && !opts.noShuffle) {
      for (let i = qs.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [qs[i], qs[j]] = [qs[j], qs[i]];
        [subjects[i], subjects[j]] = [subjects[j], subjects[i]];
      }
    }
    const dur = opts.durMs !== undefined ? opts.durMs : durationMs();
    S = {
      name: opts.name || $('exam-name').value || 'Practice Exam',
      questions: qs,
      subjects,
      responses: qs.map(() => -1),
      status: qs.map(() => 'not-visited'),
      qTime: qs.map(() => 0), // ms spent on each question
      current: 0,
      plus: opts.plus !== undefined ? opts.plus : +$('marks-correct').value || 0,
      minus: opts.minus !== undefined ? opts.minus : Math.abs(+$('marks-wrong').value || 0),
      start: Date.now(),
      end: dur ? Date.now() + dur : null,
      submitted: false,
      mistakePractice: !!opts.mistakePractice,
      practice: !!(opts.practice || opts.mistakePractice),
    };
    S.status[0] = 'not-answered';
    save();
    openExam();
  }

  function openExam() {
    $('exam-title').textContent = S.name;
    $('q-marks').textContent = `+${S.plus}  /  −${S.minus}`;
    const bi = S.questions.find((q) => q.alt);
    const lang = $('lang');
    lang.classList.toggle('hidden', !bi);
    if (bi) {
      lang.options[1].textContent = langName(bi.text) + ' only';
      lang.options[2].textContent = langName(bi.alt.text) + ' only';
      lang.value = S.lang || 'both';
    }
    if (!S.qTime) S.qTime = S.questions.map(() => 0);
    S.lastSwitch = Date.now(); // time while the page was closed is not counted
    show('exam');
    drawer(false);
    renderQuestion();
    clearInterval(timerHandle);
    tick();
    timerHandle = setInterval(tick, 1000);
  }

  // add the time since the last switch to the question on screen
  function trackTime() {
    if (!S || S.submitted || !S.qTime) return;
    const now = Date.now();
    S.qTime[S.current] += now - (S.lastSwitch || now);
    S.lastSwitch = now;
  }

  let tickCount = 0;
  function tick() {
    if (++tickCount % 5 === 0) { trackTime(); save(); }
    const box = $('timer').parentElement;
    if (!S.end) { $('timer').textContent = '∞'; return; }
    const left = Math.max(0, S.end - Date.now());
    const t = Math.floor(left / 1000);
    $('timer').textContent = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60]
      .map((n) => String(n).padStart(2, '0')).join(':');
    box.classList.toggle('warn', left <= 5 * 60000);
    if (left <= 0) { alert('Time is up! Your exam is being submitted.'); finish(); }
  }

  function renderQuestion() {
    const i = S.current, q = S.questions[i];
    $('q-number').textContent = `Question ${i + 1} of ${S.questions.length}`;
    const lang = q.alt ? (S.lang || 'both') : 'main';
    const showMain = lang !== 'alt', showAlt = lang !== 'main';
    $('q-text').innerHTML =
      (showMain ? `<div>${esc(q.text)}</div>` : '') +
      (showAlt ? `<div class="${showMain ? 'q-alt' : ''}">${esc(q.alt.text)}</div>` : '');
    $('q-options').innerHTML = q.options.map((o, j) => {
      const main = showMain ? esc(o) : '';
      const alt = showAlt ? esc(q.alt.options[j]) : '';
      const body = showMain && showAlt
        ? main + (altOpt(q, j) ? `<span class="alt-line">${alt}</span>` : '')
        : main || alt;
      return `
      <label class="opt ${S.responses[i] === j ? 'selected' : ''}">
        <input type="radio" name="opt" value="${j}" ${S.responses[i] === j ? 'checked' : ''} />
        <span><strong>(${label(q, j)})</strong> ${body}</span>
      </label>`;
    }).join('');
    $('btn-prev').disabled = i === 0;
    renderPalette();
  }

  // Selecting an option is only "saved" via Save & Next / Mark for Review, like real CBT exams.
  let pending = -1;
  $('q-options').addEventListener('change', (e) => {
    pending = +e.target.value;
    document.querySelectorAll('.opt').forEach((el, j) => el.classList.toggle('selected', j === pending));
  });

  function currentChoice() {
    const checked = document.querySelector('#q-options input:checked');
    return checked ? +checked.value : -1;
  }

  function goTo(i) {
    if (i < 0 || i >= S.questions.length) return;
    trackTime();
    S.current = i;
    if (S.status[i] === 'not-visited') S.status[i] = 'not-answered';
    pending = -1;
    save();
    renderQuestion();
    if (window.scrollY > 60) window.scrollTo(0, 0); // a new question starts at the top
  }

  $('btn-next').addEventListener('click', () => {
    const i = S.current, c = currentChoice();
    S.responses[i] = c;
    S.status[i] = c >= 0 ? 'answered' : 'not-answered';
    if (i < S.questions.length - 1) goTo(i + 1); else { save(); renderPalette(); }
  });
  $('btn-mark').addEventListener('click', () => {
    const i = S.current, c = currentChoice();
    S.responses[i] = c;
    S.status[i] = c >= 0 ? 'answered-marked' : 'marked';
    if (i < S.questions.length - 1) goTo(i + 1); else { save(); renderPalette(); }
  });
  $('btn-clear').addEventListener('click', () => {
    const i = S.current;
    S.responses[i] = -1;
    S.status[i] = 'not-answered';
    save();
    renderQuestion();
  });
  $('btn-prev').addEventListener('click', () => goTo(S.current - 1));
  $('lang').addEventListener('change', (e) => {
    const keep = currentChoice(); // don't lose an unsaved selection when switching language
    S.lang = e.target.value;
    save();
    renderQuestion();
    if (keep >= 0) document.querySelector(`#q-options input[value="${keep}"]`).click();
  });
  $('palette').addEventListener('click', (e) => {
    const i = e.target.dataset.q;
    if (i !== undefined) { goTo(+i); drawer(false); }
  });

  function counts() {
    const c = { 'answered': 0, 'not-answered': 0, 'not-visited': 0, 'marked': 0, 'answered-marked': 0 };
    S.status.forEach((s) => c[s]++);
    return c;
  }

  function renderPalette() {
    $('palette').innerHTML = S.status.map((s, i) =>
      `<button class="pill ${s} ${i === S.current ? 'current' : ''}" data-q="${i}">${i + 1}</button>`).join('');
    const c = counts();
    Object.keys(c).forEach((k) => ($('c-' + k).textContent = c[k]));
    $('pal-count').textContent = `${S.current + 1}/${S.questions.length}`;
  }

  /* ---------------- Mobile: palette drawer, swipe, keys ---------------- */
  function drawer(open) {
    $('palette-panel').classList.toggle('open', open);
    $('drawer-backdrop').classList.toggle('open', open);
  }
  $('btn-palette').addEventListener('click', () => drawer(true));
  $('btn-drawer-close').addEventListener('click', () => drawer(false));
  $('drawer-backdrop').addEventListener('click', () => drawer(false));

  // Swipe / arrow keys move like Save & Next / Previous, keeping a newly picked option.
  function step(dir) {
    if (!S || S.submitted) return;
    const i = S.current;
    if (dir < 0) { goTo(i - 1); return; }
    if (i >= S.questions.length - 1) return;
    if (currentChoice() !== S.responses[i]) $('btn-next').click(); // newly picked → save it
    else goTo(i + 1);
  }
  let touch = null;
  const qPanel = document.querySelector('.q-panel');
  qPanel.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('.q-actions')) { touch = null; return; }
    touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
  }, { passive: true });
  qPanel.addEventListener('touchend', (e) => {
    if (!touch) return;
    const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
    const quick = Date.now() - touch.t < 700;
    touch = null;
    if (quick && Math.abs(dx) > 70 && Math.abs(dx) > 1.8 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
  }, { passive: true });
  // Keyboard: ← → move, 1-4 or a-d pick an option
  document.addEventListener('keydown', (e) => {
    if (!S || S.submitted || !$('screen-exam').classList.contains('active') || !$('modal').classList.contains('hidden')) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'radio') return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (/^[1-8a-h]$/i.test(e.key)) {
      const j = /\d/.test(e.key) ? +e.key - 1 : e.key.toLowerCase().charCodeAt(0) - 97;
      const inp = document.querySelector(`#q-options input[value="${j}"]`);
      if (inp) { e.preventDefault(); inp.click(); }
    }
  });

  $('btn-submit').addEventListener('click', () => {
    const c = counts();
    $('modal-summary').innerHTML = `<table>
      <tr><td>Total questions</td><td>${S.questions.length}</td></tr>
      <tr><td>Answered</td><td>${c.answered + c['answered-marked']}</td></tr>
      <tr><td>Not answered</td><td>${c['not-answered']}</td></tr>
      <tr><td>Marked for review</td><td>${c.marked + c['answered-marked']}</td></tr>
      <tr><td>Not visited</td><td>${c['not-visited']}</td></tr>
    </table>`;
    drawer(false);
    $('modal').classList.remove('hidden');
  });
  $('modal-cancel').addEventListener('click', () => $('modal').classList.add('hidden'));
  $('modal-ok').addEventListener('click', () => { $('modal').classList.add('hidden'); finish(); });

  /* ---------------- Result ---------------- */
  function finish() {
    if (!S || S.submitted) return;
    clearInterval(timerHandle);
    trackTime();
    S.submitted = true;
    S.finishedAt = Date.now();
    Analytics.record(S); // history + mistake notebook, on this device only
    save();
    renderResult();
    show('result');
  }

  function outcome(i) {
    const r = S.responses[i], a = S.questions[i].answer;
    if (r < 0) return 'skipped';
    if (a < 0) return 'unscored';
    return r === a ? 'correct' : 'wrong';
  }

  let reviewFilter = 'all';
  function renderResult() {
    const n = S.questions.length;
    const out = S.questions.map((_, i) => outcome(i));
    const correct = out.filter((o) => o === 'correct').length;
    const wrong = out.filter((o) => o === 'wrong').length;
    const skipped = out.filter((o) => o === 'skipped').length;
    const scorable = S.questions.filter((q) => q.answer >= 0).length;
    const score = +(correct * S.plus - wrong * S.minus).toFixed(2);
    const max = +(scorable * S.plus).toFixed(2);
    const attempted = correct + wrong;
    const accuracy = attempted ? Math.round((correct / attempted) * 100) : 0;
    const took = Math.round(((S.finishedAt || Date.now()) - S.start) / 1000);
    const tookLabel = `${Math.floor(took / 3600)}h ${Math.floor((took % 3600) / 60)}m ${took % 60}s`;

    $('result-title').textContent = `Result – ${S.name}`;
    const card = (v, l, cls = '') => `<div class="rc ${cls}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    $('result-cards').innerHTML =
      card(`${score} / ${max}`, 'Score', 'main') +
      card(correct, 'Correct') + card(wrong, 'Wrong') + card(skipped, 'Not attempted') +
      card(accuracy + '%', 'Accuracy') + card(tookLabel, 'Time taken') +
      (scorable < n ? card(n - scorable, 'No answer key') : '');
    $('result-analysis').innerHTML = Analytics.resultHTML(S);
    renderReview();
  }

  // Practice set from this result: wrong, or wrong + not attempted
  $('result-analysis').addEventListener('click', (e) => {
    const go = e.target.closest('[data-goto]');
    if (go) {
      reviewFilter = 'all';
      renderReview();
      const el = $('rq-' + go.dataset.goto);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const p = e.target.closest('[data-practice]');
    if (!p) return;
    const want = p.dataset.practice === 'wrong' ? ['wrong'] : ['wrong', 'skipped'];
    const idx = S.questions.map((_, i) => i).filter((i) => want.includes(outcome(i)));
    if (!idx.length) return;
    const perQ = S.end ? (S.end - S.start) / S.questions.length : 60000;
    reviewFilter = 'all';
    startExam(idx.map((i) => S.questions[i]), {
      name: S.name.replace(/ – practice$/, '') + ' – practice',
      durMs: Math.ceil((perQ * idx.length) / 60000) * 60000,
      plus: S.plus, minus: S.minus, practice: true,
      subjects: idx.map((i) => (S.subjects ? S.subjects[i] : 'Other')),
    });
  });

  /* ---------------- My Progress ---------------- */
  let mistakeFilter = 'all';
  function renderProgress() {
    $('progress-body').innerHTML = Analytics.progressHTML(mistakeFilter);
    Analytics.wireChart($('progress-body'));
  }
  document.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.nav === 'progress') { renderProgress(); show('progress'); }
    else show('upload');
  }));
  $('progress-body').addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.delAttempt) { Analytics.deleteAttempt(t.dataset.delAttempt); renderProgress(); }
    else if (t.dataset.delMistake) { Analytics.deleteMistake(t.dataset.delMistake); renderProgress(); }
    else if (t.dataset.mfilter) { mistakeFilter = t.dataset.mfilter; renderProgress(); }
    else if (t.hasAttribute('data-clear-all')) {
      if (confirm('Delete all your test history and the mistake notebook from this device?')) { Analytics.clearAll(); renderProgress(); }
    } else if (t.dataset.practiceMistakes) {
      const qs = Analytics.mistakesFor(t.dataset.practiceMistakes);
      if (!qs.length) return;
      startExam(qs, { name: 'Mistake notebook practice', durMs: qs.length * 60000, plus: 1, minus: 0, subjects: qs.map(Analytics.classify), noShuffle: true, mistakePractice: true });
    }
  });

  function renderReview() {
    document.querySelectorAll('#review-filters .chip').forEach((c) => c.classList.toggle('active', c.dataset.f === reviewFilter));
    const badge = { correct: 'Correct', wrong: 'Wrong', skipped: 'Not attempted', unscored: 'No key' };
    $('review-list').innerHTML = S.questions.map((q, i) => {
      const o = outcome(i);
      if (reviewFilter !== 'all' && o !== reviewFilter) return '';
      return `<div class="rq ${o}" id="rq-${i}">
        <div class="row gap"><strong>Q${i + 1}.</strong>${S.subjects ? `<span class="muted small">${esc(S.subjects[i])}</span>` : ''}<span class="badge ${o === 'unscored' ? 'skipped' : o}">${badge[o]}</span></div>
        <div class="pq-text">${esc(q.text)}</div>
        ${q.alt ? `<div class="pq-text pq-alt">${esc(q.alt.text)}</div>` : ''}
        <ul class="plain">${q.options.map((opt, j) => {
          let cls = '';
          if (j === q.answer) cls = 'is-correct';
          else if (j === S.responses[i]) cls = 'is-wrong';
          const you = j === S.responses[i] ? ' <em class="small">(your answer)</em>' : '';
          const alt = altOpt(q, j) ? ` <span class="pq-alt">/ ${esc(altOpt(q, j))}</span>` : '';
          return `<li class="${cls}">(${label(q, j)}) ${esc(opt)}${alt}${you}</li>`;
        }).join('')}</ul>
        ${q.explanation ? `<div class="expl"><strong>Explanation:</strong> ${esc(q.explanation)}</div>` : ''}
      </div>`;
    }).join('') || '<p class="muted">Nothing here.</p>';
  }

  $('review-filters').addEventListener('click', (e) => {
    if (e.target.dataset.f) { reviewFilter = e.target.dataset.f; renderReview(); }
  });
  $('btn-retake').addEventListener('click', () => { reviewFilter = 'all'; startExam(S.questions); });
  $('btn-new').addEventListener('click', () => {
    localStorage.removeItem(STORE_KEY);
    S = null; parsed = []; reviewFilter = 'all';
    $('file-input').value = '';
    $('exam-name').value = '';
    setFile(null);
    show('upload');
  });

  /* ---------------- Persistence (survives page refresh) ---------------- */
  function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch (_) {} }

  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY));
      if (!saved || !saved.questions) return;
      S = saved;
      if (S.submitted) { renderResult(); show('result'); return; }
      if (S.end && S.end <= Date.now()) { finish(); return; }
      openExam();
    } catch (_) { localStorage.removeItem(STORE_KEY); }
  }

  window.addEventListener('beforeunload', (e) => {
    if (S && !S.submitted && $('screen-exam').classList.contains('active')) { e.preventDefault(); e.returnValue = ''; }
  });

  /* ---------------- Installable app (PWA) ---------------- */
  // (only when served over http/https – opened from disk, browsers block manifests and workers)
  if (/^https?:$/.test(location.protocol)) {
    const link = document.createElement('link');
    link.rel = 'manifest'; link.href = 'manifest.webmanifest';
    document.head.appendChild(link);
  }
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e;
    $('btn-install').classList.remove('hidden');
  });
  $('btn-install').addEventListener('click', async () => {
    if (!installEvt) return;
    installEvt.prompt();
    await installEvt.userChoice.catch(() => {});
    installEvt = null;
    $('btn-install').classList.add('hidden');
  });
  window.addEventListener('appinstalled', () => $('btn-install').classList.add('hidden'));

  restore();
})();
