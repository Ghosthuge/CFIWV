const assert = require('assert');
const { installVscodeStub, vscodeStub } = require('../lib/vscode-stub');
installVscodeStub();
const { detectByFile, forDocument, registerLanguage, documentSelectors } = require('../../src/lang/registry');
const { symbolSupport } = require('../../src/lang/provider');
const { registerObjectProvider, objectAt } = require('../../src/lang/objects');
const { includeGlobs } = require('../../src/core/languages');

const range = (start, end) => ({ start: { line: start }, end: { line: end } });
const document = (languageId, lines) => ({
    uri: {},
    fileName: 'src/sample.py',
    languageId,
    version: 1,
    lineCount: lines.length,
    lineAt: (i) => ({ text: lines[i] }),
});

(async () => {
    const doc = document('python', [
        'class Book:',
        '    @staticmethod',
        '    def price():',
        '        amount = 42',
        '        return amount',
        '',
        '# outside',
    ]);
    const py = forDocument(doc);
    assert.strictEqual(detectByFile('a.PYI'), py);
    assert.strictEqual(py.id, 'python');
    assert(!includeGlobs().some((g) => g.includes('py')));
    vscodeStub.commands.executeCommand = async () => [
        {
            kind: 4,
            name: 'Book',
            range: range(0, 4),
            children: [
                {
                    kind: 5,
                    name: 'price',
                    range: range(1, 4),
                    selectionRange: range(2, 2),
                    children: [{ kind: 12, name: 'amount', range: range(3, 3) }],
                },
            ],
        },
    ];
    assert.deepStrictEqual(
        (await py.listFunctions(doc)).map((f) => f.line),
        [2],
    );
    const result = await py.resolveAt(doc, doc.fileName, 3);
    assert.strictEqual(result.focus.sym, 'method:src/sample.py:Book::price');
    assert.strictEqual(result.focus.line, 3);
    assert.strictEqual((await py.resolveAt(doc, doc.fileName, 6)).reason, 'not-a-function');
    vscodeStub.commands.executeCommand = async () => undefined;
    assert.strictEqual((await py.resolveAt(doc, doc.fileName, 3)).reason, 'no-provider');
    vscodeStub.commands.executeCommand = async () => {
        throw new Error('offline');
    };
    assert.strictEqual((await py.resolveAt(doc, doc.fileName, 3)).reason, 'provider-error');
    assert.deepStrictEqual(await py.listFunctions(doc), []);

    const adapter = symbolSupport({ id: 'example', languageIds: ['demo'], extensions: ['.demo'] });
    global.CFIWV_VERSION = 'test';
    vscodeStub.window.createOutputChannel = () => ({ appendLine() {}, dispose() {} });
    let selectors;
    vscodeStub.languages = {registerCodeLensProvider(s) { selectors = s; return { dispose() {} }; }};
    const api = require('../../src/extension').activate({subscriptions:[]});
    const registration = api.registerLanguage(adapter);
    assert(selectors.some(s => s.language === 'demo'));
    assert.strictEqual(detectByFile('a.demo'), adapter);
    assert(documentSelectors().some((x) => x.language === 'demo'));
    assert.throws(() => registerLanguage(adapter), /已注册/);
    registration.dispose();
    registration.dispose();
    assert.strictEqual(detectByFile('a.demo'), undefined);
    assert(!selectors.some(s => s.language === 'demo'));
    assert(!documentSelectors().some((x) => x.language === 'demo'));

    const text = document('plaintext', ['abc', '', 'π = 3.14', 'next', '', 'tail']);
    const para = await objectAt(text, 3);
    assert.deepStrictEqual([para.start, para.end, para.text], [3, 4, 'π = 3.14\nnext']);
    await assert.rejects(objectAt(text, 1), /选中/);
    const md = document('markdown', ['previous', '# 一', 'a', '## 二', 'b']);
    const section = await objectAt(md, 2);
    assert.deepStrictEqual([section.title, section.text], ['一', '# 一\na']);
    const ext = api.registerObjectProvider('markdown', () => ({ start: 2, end: 2, title: '术语', kind: 'definition' }));
    assert.strictEqual((await objectAt(md, 2)).kind, 'definition');
    await assert.rejects(objectAt(md, 4), /无效/);
    assert.throws(() => registerObjectProvider('markdown', () => {}), /重复/);
    ext.dispose();
    assert.strictEqual((await objectAt(md, 2)).title, '一');
    const slow = registerObjectProvider('markdown', async (d) => {
        d.version++;
        return { start: 2, end: 2 };
    });
    await assert.rejects(objectAt(md, 2), /已变化/);
    slow.dispose();
    await assert.rejects(objectAt(document('plaintext', ['A'.repeat(8001)]), 0), /过长/);
    console.log('ok - Python symbol service, disposable adapters, bounded text and custom object ranges');
})().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
