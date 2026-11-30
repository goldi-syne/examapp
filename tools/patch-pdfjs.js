/*
 * Patches pdf.js 3.11.174's worker so getTextContent() honours /ActualText.
 *
 * Why: many Indian exam PDFs (Marathi/Hindi, e.g. MPSC papers) use legacy
 * Devanagari fonts whose ToUnicode maps are wrong ("महात्मा" comes out as
 * "महयातमया"). The correct text is stored in marked-content spans:
 *     /Span <</ActualText <FEFF093E>>> BDC <003E>Tj EMC
 * Stock pdf.js ignores these. This patch emits the ActualText once per span
 * and suppresses the span's glyph text.
 *
 * Usage: node tools/patch-pdfjs.js <in pdf.worker.js> <out pdf.worker.js>
 */
const fs = require('fs');

function patch(src) {
  const edits = [
    // 1. a stack of active ActualText spans, scoped to getTextContent()
    [
      '    function handleSetFont(fontName, fontRef) {',
      '    const actualTextStack = [];\n' +
      '    function currentActualText() {\n' +
      '      for (let i = actualTextStack.length - 1; i >= 0; i--) if (actualTextStack[i]) return actualTextStack[i];\n' +
      '      return null;\n' +
      '    }\n' +
      '    function handleSetFont(fontName, fontRef) {',
    ],
    // 2. emit ActualText instead of the (wrong) glyph unicode
    [
      '        textChunk.str.push(glyphUnicode);',
      '        const __at = currentActualText();\n' +
      '        if (__at) {\n' +
      '          if (!__at.used) { textChunk.str.push(__at.text); __at.used = true; }\n' +
      '        } else {\n' +
      '          textChunk.str.push(glyphUnicode);\n' +
      '        }',
    ],
    // 3. push on BDC (with or without ActualText) ...
    [
      '          case _util.OPS.beginMarkedContentProps:\n            flushTextContentItem();\n            if (includeMarkedContent) {',
      '          case _util.OPS.beginMarkedContentProps:\n            flushTextContentItem();\n' +
      '            {\n' +
      '              const __props = args[1] instanceof _primitives.Dict ? args[1] : null;\n' +
      '              const __raw = __props ? __props.get("ActualText") : undefined;\n' +
      '              actualTextStack.push(typeof __raw === "string" ? { text: (0, _util.stringToPDFString)(__raw), used: false } : null);\n' +
      '            }\n' +
      '            if (includeMarkedContent) {',
    ],
    [
      '          case _util.OPS.beginMarkedContent:\n            flushTextContentItem();\n            if (includeMarkedContent) {',
      '          case _util.OPS.beginMarkedContent:\n            flushTextContentItem();\n            actualTextStack.push(null);\n            if (includeMarkedContent) {',
    ],
    // 4. ... and pop on EMC
    [
      '          case _util.OPS.endMarkedContent:\n            flushTextContentItem();\n            if (includeMarkedContent) {',
      '          case _util.OPS.endMarkedContent:\n            flushTextContentItem();\n            actualTextStack.pop();\n            if (includeMarkedContent) {',
    ],
  ];
  for (const [from, to] of edits) {
    const n = src.split(from).length - 1;
    if (n !== 1) throw new Error(`Patch anchor found ${n} times (expected 1):\n${from}`);
    src = src.replace(from, to);
  }
  return '/* Patched by exam-app tools/patch-pdfjs.js: ActualText support in getTextContent */\n' + src;
}

if (require.main === module) {
  const [, , input, output] = process.argv;
  fs.writeFileSync(output, patch(fs.readFileSync(input, 'utf8')));
  console.log('patched ->', output);
}
module.exports = { patch };
