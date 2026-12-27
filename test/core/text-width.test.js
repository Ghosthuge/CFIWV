// test/core/text-width.test.js
// Pin the display-width model (src/core/textWidth.ts) to the edge-label classifier
// (media/canvas/labels.js). The two files cannot import each other (labels.js is ESM
// for the browser bundle, textWidth.ts is loaded through a CJS require hook in Node),
// so this test sweeps the code points and fails if the classes ever diverge.
const assert = require('assert');
const path = require('path');

const { displayWidthEm, LABEL_MAX_EM, WIDE } = require('../../src/core/textWidth.ts');
const { estimateLabelBox, LABEL_PAD } = require('../../media/canvas/labels.js');

// --- displayWidthEm behaviour -----------------------------------------------
assert.strictEqual(displayWidthEm(''), 0);
assert.strictEqual(displayWidthEm('abc'), 3 * 0.55);
assert.strictEqual(displayWidthEm('中文'), 2 * 1);
assert.strictEqual(displayWidthEm('a中b'), 2 * 0.55 + 1);
assert.ok(displayWidthEm('ひらがな') === 4, 'kana are wide');
assert.ok(displayWidthEm('한국어') === 3, 'hangul syllables are wide');
assert.ok(displayWidthEm('ＡＢ') === 2, 'fullwidth latin are wide');
console.log('ok - displayWidthEm classifies CJK/kana/hangul/fullwidth');

// --- LABEL_MAX_EM rationale --------------------------------------------------
assert.strictEqual(LABEL_MAX_EM, 14, 'card budget is 14em (228px card, ~197px available)');

// --- pin: labels.js and textWidth.ts agree on wide-char classification -------
// Sweep the ranges both regexes claim to cover; every char must classify the same way.
const ranges = [
    [0x0020, 0x007F],   // ASCII
    [0x1100, 0x115F],   // Hangul Jamo
    [0x2E80, 0x2FFF],   // CJK radicals supplement
    [0x3000, 0x30FF],   // CJK symbols, Hiragana, Katakana
    [0x3100, 0x312F],   // Bopomofo
    [0x31A0, 0x31BF],   // Bopomofo Extended
    [0x3200, 0x32FF],   // Enclosed CJK
    [0x3400, 0x4DBF],   // CJK Unified Ideographs Extension A
    [0x4E00, 0x9FFF],   // CJK Unified Ideographs
    [0xAC00, 0xD7AF],   // Hangul Syllables
    [0xF900, 0xFAFF],   // CJK Compatibility Ideographs
    [0xFE30, 0xFE4F],   // CJK Compatibility Forms
    [0xFF00, 0xFF60],   // Fullwidth Forms
    [0xFFE0, 0xFFE6],   // Fullwidth Signs
];
let checked = 0;
const MID_PX = LABEL_PAD * 2 + (11 + 6.1) / 2;
for (const [lo, hi] of ranges) {
    for (let cp = lo; cp <= hi; cp++) {
        const char = String.fromCodePoint(cp);
        const labelsWide = estimateLabelBox(char).width > MID_PX;
        const modelWide = WIDE.test(char);
        assert.strictEqual(
            labelsWide,
            modelWide,
            `U+${cp.toString(16).toUpperCase().padStart(4, '0')}: labels.js ${labelsWide ? 'wide' : 'narrow'}, textWidth ${modelWide ? 'wide' : 'narrow'}`,
        );
        checked++;
    }
}
console.log(`ok - labels.js and textWidth.ts agree on ${checked} code points`);

// --- pin: labels.js uses the same wide/narrow classification -----------------
// labels.js uses 11px and 6.1px (quantised from 0.55em*11px ≈ 6.05 → 6.1 for historical
// reasons). The exact px values don't need to match the em model * 11 exactly; what matters
// is that the wide/narrow classification is identical. The sweep above pins that.
// Here we just verify labels.js's width is consistent with its own constants.
const samples = ['hello', '中文', 'mixed混合', 'ひらがな', 'ＡＢＣ', 'a中b文c'];
for (const text of samples) {
    let narrow = 0, wide = 0;
    for (const char of text) {
        if (WIDE.test(char)) wide++; else narrow++;
    }
    const expectedPx = LABEL_PAD * 2 + narrow * 6.1 + wide * 11;
    const actual = estimateLabelBox(text).width;
    assert.ok(
        Math.abs(actual - expectedPx) < 0.001,
        `"${text}": expected ~${expectedPx}px, got ${actual}px`,
    );
}
console.log('ok - estimateLabelBox uses consistent px constants (6.1 narrow, 11 wide)');
