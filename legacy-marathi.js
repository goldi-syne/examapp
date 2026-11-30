/*
 * Converts Marathi/Hindi typed in legacy Shree-Lipi fonts (SHREE-DEV-0714 family,
 * very common in Maharashtra DTP / MPSC coaching papers) into real Unicode.
 *
 * Such PDFs store keyboard codes instead of Devanagari:
 *     "Imbrbn¡H$s ¶mo½¶ n¶m©¶ {ZdS>m"  ->  "खालीलपैकी योग्य पर्याय निवडा"
 *
 * Also decides, line by line, whether text is legacy-encoded or ordinary English
 * (bilingual papers mix both), so English lines are left untouched.
 */
(function (root) {
  const PREI = '';  // pre-base ि  (typed before the consonant in legacy fonts)
  const PREI_N = ''; // pre-base िं
  const REPH = '';  // र् typed after the syllable it belongs to

  // Half-consonant glyphs. Half form + "m" (the ा stroke) = full consonant.
  const HALF = {
    '³': 'क्', '»': 'ख्', '½': 'ग्', 'À': 'च्', 'Á': 'ज्', 'Ê': 'ण्', 'Ë': 'त्', 'Í': 'त्र्',
    'Ý': 'न्', 'ñ': 'स्', 'î': 'ष्', 'ì': 'व्', 'ë': 'ल्', 'è': 'ऱ्', 'æ': 'य्', 'ã': 'ब्',
    'ß': 'प्', 'ú': 'क्ष्', 'Ü': 'ध्', 'Î': 'त्त्', 'í': 'श्', 'å': 'म्', '¿': 'घ्',
    'Ï': 'थ्', 'Š': 'क्', 'ä': 'भ्', 'â': 'फ्', 'ù': 'ळ्', 'Â': 'झ्',
  };

  const MAP = {
    // vowels / vowel combinations
    'Am¡': 'औ', 'Amo': 'ओ', 'Am°': 'ऑ', 'Am': 'आ', 'A°': 'ॲ', 'Eo': 'ऐ', 'B©': 'ई',
    'A': 'अ', 'B': 'इ', 'C': 'उ', 'D': 'ऊ', 'E': 'ए', 'F': 'ऋ',
    // consonants
    'H': 'क', 'I': 'ख', 'J': 'ग', 'K': 'घ', 'L': 'ङ', 'M': 'च', 'N': 'छ', 'O': 'ज', 'P': 'झ',
    'Q': 'ट', 'R': 'ठ', 'S': 'ड', 'T': 'ढ', 'U': 'ण', 'V': 'त', 'W': 'थ', 'X': 'द', 'Y': 'ध', 'Z': 'न',
    'a': 'र', 'b': 'ल', 'd': 'व', 'e': 'श', 'f': 'ष', 'g': 'स', 'h': 'ह', 'i': 'ळ', 'j': 'क्ष', 'k': 'ज्ञ',
    'n': 'प', '\\': 'फ', '’': 'फ', '~': 'ब', '^': 'भ', '_': 'म', '‘': 'म', '`': 'य', '¶': 'य',
    // conjuncts
    'º': 'क्त', 'Ì': 'त्र', 'à': 'प्र', 'ï': 'ष्ट', 'é': 'रु', 'c': 'ल', 'á': 'ण',
    'Å': 'ट्ट', '¸': 'क्क', 'Þ': 'न्न', 'ƒ': 'च्च', 'l': 'श्र', 'ü': 'श्च', 'ð': 'ष्ठ', '¾': 'ग्न',
    'œ': 'श्व', '÷': 'ह्म', 'ý': 'श्न', 'ò': 'स्र', 'Ó': 'द्घ', 'È': 'ड्ड', 'ö': 'हृ', '¹': 'क्व', 'ê': 'रू', '„': 'ल्ल',
    'ø': 'ह्य', 'Ç': 'ठ्ठ', 'Ð': 'द्र', 'Ú': 'द्य', 'Û': 'द्व', 'Ò': 'द्ग', 'Ô': 'द्द', 'Ù': 'द्म', 'Õ': 'द्ध',
    // vowel signs & marks
    'mo': 'ो', 'm¡': 'ौ', 'm°': 'ॉ', 'm': 'ा', 'o': 'े', 'r': 'ी', 's': 'ी', 'w': 'ु', 'þ': 'ु',
    'y': 'ू', 'ÿ': 'ू', '¥': 'ृ', '¡': 'ै', '§': 'ं', '±': 'ँ', '°': 'ॅ', '|': 'ें', 't': 'ी',
    '¢': 'ैं', '¨': 'ं', '…': 'ः', 'ç': '्य',
    '«': '्र', '´': '्र', '²': '्',
    '{': PREI, 'p': PREI, '[': PREI, 'q': PREI_N, '©': REPH, '}': 'े' + REPH, 'ª': 'ं' + REPH, 'u': 'ी' + REPH,
    // glyph parts with no sound of their own (H$ = क, Q> = ट ...)
    '$': '', '>': '',
  };
  for (const h in HALF) MAP[h + 'm'] = HALF[h].slice(0, -1); // e.g. "ìm" = व
  Object.assign(MAP, HALF);
  const KEYS = Object.keys(MAP).sort((a, b) => b.length - a.length);
  const MAX_KEY = KEYS[0].length;

  const CONS = /[क-हक़-य़]/;
  const SIGN = /[ऀ-ःऺ-ौॎॏॕ-ॗॢॣ]/;

  // English bits that appear inside legacy Marathi lines and must stay as they are:
  // roman numerals "(iv)", match codes "a-iii", abbreviations "CPI", "(SDG)".
  const KEEP = /(^|[\s(\[,\/\-])((?:[a-dA-D]-)?(?:i{1,3}|iv|vi{0,3}|ix|x{1,3})|[A-Z]{2,}\d*|\(\s*[a-h]\s*\)|\(\s*(?:I{1,3}|IV|VI{0,3}|IX|X{1,3})\s*\))(?=[\s)\],.;:\/\-]|$)/g;

  function convert(text) {
    const kept = [];
    text = text.replace(KEEP, (m, pre, tok) => { kept.push(tok); return pre + '' + (kept.length - 1) + ''; });
    return convertRaw(text).replace(/(\d+)/g, (m, i) => kept[+i]);
  }

  function convertRaw(text) {
    // 1. tokenise (longest match first)
    let out = '';
    for (let i = 0; i < text.length;) {
      let hit = null;
      for (let len = Math.min(MAX_KEY, text.length - i); len > 0 && !hit; len--) {
        const k = text.substr(i, len);
        if (MAP[k] !== undefined) hit = k;
      }
      if (hit) { out += MAP[hit]; i += hit.length; } else { out += text[i]; i++; }
    }
    const a = [...out];

    // 2. pre-base ि / िं: move after the following consonant cluster (C(्C)*)
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== PREI && a[i] !== PREI_N) continue;
      let j = i + 1;
      if (j >= a.length || !CONS.test(a[j])) { a[i] = a[i] === PREI ? 'ि' : 'िं'; continue; }
      j++;
      while (a[j] === '़') j++;
      while (a[j] === '्' && CONS.test(a[j + 1] || '')) { j += 2; while (a[j] === '़') j++; }
      const mark = a[i] === PREI ? ['ि'] : ['ि', 'ं'];
      a.splice(i, 1);
      a.splice(j - 1, 0, ...mark);
      i = j - 1 + mark.length - 1;
    }

    // 3. reph: put र् before the preceding cluster (skipping its vowel signs)
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== REPH) continue;
      let j = i - 1;
      while (j >= 0 && SIGN.test(a[j])) j--;
      if (j < 0 || !CONS.test(a[j])) { a.splice(i, 1, 'र्'); continue; }
      while (j >= 2 && a[j - 1] === '्' && CONS.test(a[j - 2])) j -= 2;
      a.splice(i, 1);
      a.splice(j, 0, 'र', '्');
      i++;
    }

    return a.join('')
      .replace(/््+/g, '्')
      .replace(/ाे/g, 'ो').replace(/ाै/g, 'ौ').replace(/अा/g, 'आ')
      .replace(/ेे/g, 'े');
  }

  // ---- line classification -------------------------------------------------
  const SIG = /[$\{\}§©¡¶‘`~^_\\¥«´°±²³µº»½À-ÿ„]|’\$/;
  const STOP = new Set('the of is are was were which following what who whom and in to for by with from that this these those correct incorrect statement statements option options not only all above none'.split(' '));

  function classify(line) {
    if (/[ऀ-ॿ]/.test(line)) return 'unicode';
    const words = line.split(/\s+/).filter((w) => /[A-Za-z -ÿ$\{\}~^_\\`‘’„]/.test(w));
    if (!words.length) return 'neutral';
    let legacy = 0, stops = 0;
    for (const w of words) {
      if (SIG.test(w) || /[a-z][A-Z]/.test(w)) legacy++;
      if (STOP.has(w.toLowerCase().replace(/[^a-z]/g, ''))) stops++;
    }
    const ratio = legacy / words.length;
    if (stops >= 2 && ratio < 0.6) return 'english';
    if (ratio >= 0.3) return 'legacy';
    if (stops >= 1) return 'english';
    return 'neutral';
  }

  // Is this text worth converting at all? (enough legacy-looking lines)
  function looksLegacy(lines) {
    let legacy = 0, total = 0;
    for (const l of lines) { const c = classify(l); if (c === 'legacy') legacy++; if (c !== 'neutral') total++; }
    return total > 0 && legacy >= 5 && legacy / total >= 0.15;
  }

  function convertLines(lines) {
    if (!looksLegacy(lines)) return lines;
    let prev = 'english';
    return lines.map((l) => {
      let c = classify(l);
      // ambiguous line with a real word (e.g. a wrapped "Amho?"): follow context;
      // lines of only codes like "1) a-iii, b-iv" or "(1) IV I III II" stay unchanged
      if (c === 'neutral') {
        const real = l.split(/[\s,;:()\-]+/).some((w) => /[A-Za-z]{3,}/.test(w) && !/^(?:[ivxIVX]+)$/.test(w));
        c = real ? prev : 'neutral';
      }
      if (c === 'legacy' || c === 'english') prev = c;
      return c === 'legacy' ? convert(l) : l;
    });
  }

  const api = { convert, convertLines, classify, looksLegacy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LegacyMarathi = api;
})(this);
