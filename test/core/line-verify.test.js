// test/core/line-verify.test.js
// Tier 1 line verification: the annotated line itself must contain the symbol name.
// A nearby hit is reported as `wrong-line` with a suggestion — never as `ok`.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { verifyLines, suggestFixes } = require('../../src/core/lineVerify.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-lineverify-'));
const srcFile = path.join(tmp, 'example.c');
fs.writeFileSync(srcFile, [
    '// example.c',
    'int helper(int x) { return x + 1; }',
    '',
    'void process(int a, int b) {',
    '    int c = helper(a);',
    '    int d = helper(b);',
    '    return c + d;',
    '}',
    '',
    'int main() {',
    '    return process(1, 2);',
    '}',
].join('\n'));

// --- ok: annotated line is the declaration line ------------------------------
const okResult = verifyLines(tmp, [{ sym: 'function:example.c:process', file: 'example.c', line: 4 }]);
assert.strictEqual(okResult.length, 1);
assert.strictEqual(okResult[0].status, 'ok');

// Repeated symbols in one file share a read, even when the input is interleaved.
const originalRead = fs.readFileSync;
let reads = 0;
try {
    fs.readFileSync = (file, ...args) => {
        if (file === srcFile) reads++;
        return originalRead(file, ...args);
    };
    const batch = verifyLines(tmp, [
        {sym: 'function:example.c:process', file: 'example.c', line: 4},
        {sym: 'function:no.c:no', file: 'no.c', line: 1},
        {sym: 'function:example.c:main', file: 'example.c', line: 1},
    ]);
    assert.strictEqual(reads, 1);
    assert.deepStrictEqual(batch.map(r => r.status), ['ok', 'file-not-found', 'wrong-line']);
} finally {
    fs.readFileSync = originalRead;
}

// --- off-by-one: line 5 does not mention process; never "ok" ------------------
const offByOne = verifyLines(tmp, [{ sym: 'function:example.c:process', file: 'example.c', line: 5 }]);
assert.strictEqual(offByOne[0].status, 'wrong-line', 'off-by-one must not pass as ok');
assert.ok(offByOne[0].suggestion, 'should suggest the nearest declaration line');
assert.strictEqual(offByOne[0].suggestion.line, 4);

// --- wrong-line: line is far from the function --------------------------------
const wrongResult = verifyLines(tmp, [{ sym: 'function:example.c:main', file: 'example.c', line: 1 }], { contextLines: 2 });
assert.strictEqual(wrongResult.length, 1);
assert.strictEqual(wrongResult[0].status, 'wrong-line');
assert.ok(wrongResult[0].suggestion, 'should suggest the correct line');
assert.strictEqual(wrongResult[0].suggestion.line, 10);

// --- a wider context window does not turn a wrong line into ok ----------------
const wideResult = verifyLines(tmp, [{ sym: 'function:example.c:main', file: 'example.c', line: 1 }], { contextLines: 20 });
assert.strictEqual(wideResult[0].status, 'wrong-line', 'the old ±10 window used to report ok here');
assert.strictEqual(wideResult[0].suggestion.line, 10);

// --- missing: symbol name not in file at all ---------------------------------
const missingResult = verifyLines(tmp, [{ sym: 'function:example.c:nonexistent', file: 'example.c', line: 1 }]);
assert.strictEqual(missingResult.length, 1);
assert.strictEqual(missingResult[0].status, 'missing');

// --- file-not-found: file does not exist -------------------------------------
const notFoundResult = verifyLines(tmp, [{ sym: 'function:missing.c:foo', file: 'missing.c', line: 1 }]);
assert.strictEqual(notFoundResult.length, 1);
assert.strictEqual(notFoundResult[0].status, 'file-not-found');

// --- no-evidence: symbol has no file:line ------------------------------------
const noEvidenceResult = verifyLines(tmp, [{ sym: 'function:example.c:foo' }]);
assert.strictEqual(noEvidenceResult.length, 1);
assert.strictEqual(noEvidenceResult[0].status, 'no-evidence');

// --- suggestFixes: extract suggestions from wrong-line results ---------------
const fixes = suggestFixes(wrongResult);
assert.strictEqual(fixes.size, 1);
assert.strictEqual(fixes.get('function:example.c:main').line, 10);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('OK line-verify: exact line, off-by-one is wrong-line, suggestions');
