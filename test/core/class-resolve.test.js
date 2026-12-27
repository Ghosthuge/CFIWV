// Class resolution (resolveClass in src/graph/builder.ts) must keep its exact semantics now
// that the candidate set comes from a name index instead of a filter over every class:
//   - a unique bare name resolves;
//   - a namespace-qualified name resolves;
//   - two same-named classes are told apart by the enclosing namespace, then by what the
//     calling file can see (and, when several are visible, by candidate order);
//   - a name that stays ambiguous resolves to nothing (no edge is invented);
//   - out-of-class method definitions and `new T()` still find their class.
//
//   node test/run.js test/core/class-resolve.test.js
const assert = require('assert');
const path = require('path');

const { buildGraph } = require('../../src/graph/builder.ts');

const FILES = {
    // 1. unique bare name
    'base.h': 'class Base { public: virtual ~Base(); };\n',
    'derived.h': '#include "base.h"\nclass Derived : public Base { public: void run(); };\n',

    // 2. namespace-qualified base
    'qualified.h': [
        'namespace a { class Shape { public: virtual void f(); }; }',
        'namespace b { class Box : public a::Shape { public: void f() override; }; }',
        '',
    ].join('\n'),

    // 3. same bare name, told apart by the enclosing namespace
    'ctx.h': [
        'namespace a { class Shape { public: virtual void f(); }; }',
        'namespace b {',
        'class Shape { public: virtual void f(); };',
        'class Box : public Shape { public: void f() override; };',
        '}',
        '',
    ].join('\n'),

    // 4. same qname in two files, both visible: candidate order decides
    'ord_a.h': 'namespace n { class Shape { public: virtual void f(); }; }\n',
    'ord_b.h': 'namespace n { class Shape { public: virtual void f(); }; }\n',
    'ord_user.cpp': [
        '#include "ord_a.h"',
        '#include "ord_b.h"',
        'namespace n { class Box : public Shape { public: void f() override; }; }',
        '',
    ].join('\n'),

    // 5. same qname in two files, only one visible
    'vis_one.h': 'namespace n { class Shape { public: virtual void f(); }; }\n',
    'vis_two.h': 'namespace n { class Shape { public: virtual void f(); }; }\n',
    'vis_user.cpp': [
        '#include "vis_one.h"',
        'namespace n { class Box : public Shape { public: void f() override; }; }',
        '',
    ].join('\n'),

    // 6. different namespaces, only the visible one is a suffix match
    'suf_x.h': 'namespace p { class Shape { public: virtual void f(); }; }\n',
    'suf_y.h': 'namespace q { class Shape { public: virtual void f(); }; }\n',
    'suf_user.cpp': [
        '#include "suf_x.h"',
        'class Box : public Shape { public: void f() override; };\n',
    ].join('\n'),

    // 7. both visible and neither is an exact match: ambiguous, no edge
    'amb_user.cpp': [
        '#include "suf_x.h"',
        '#include "suf_y.h"',
        'class Amb : public Shape { public: void f() override; };\n',
    ].join('\n'),

    // 8. nothing visible: ambiguous, no edge
    'hidden_user.cpp': 'class Hidden : public Shape { public: void f() override; };\n',

    // 9. method defined outside its class body, in another file
    'shape.h': 'namespace geo { class Circle { public: double area() const; }; }\n',
    'shape.cpp': [
        '#include "shape.h"',
        'namespace geo {',
        'double Circle::area() const { return 3.14; }',
        '}',
        '',
    ].join('\n'),

    // 10. `new T()` resolves through the class name
    'ctor.h': 'namespace geo { class Widget { public: Widget(); void go(); }; }\n',
    'ctor.cpp': [
        '#include "ctor.h"',
        'namespace geo {',
        'void make() { Widget* w = new Widget(); w->go(); }',
        '}',
        '',
    ].join('\n'),
};

const ORDER = [
    'base.h',
    'derived.h',
    'qualified.h',
    'ctx.h',
    'ord_a.h',
    'ord_b.h',
    'ord_user.cpp',
    'vis_one.h',
    'vis_two.h',
    'vis_user.cpp',
    'suf_x.h',
    'suf_y.h',
    'suf_user.cpp',
    'amb_user.cpp',
    'hidden_user.cpp',
    'shape.h',
    'shape.cpp',
    'ctor.h',
    'ctor.cpp',
];

const graph = buildGraph(ORDER.map((file) => ({ path: file, text: FILES[file] })));

function node(id) {
    const found = graph.nodes.find((n) => n.id === id);
    assert.ok(found, `graph is missing node ${id}`);
    return found;
}

function hasEdge(kind, source, target) {
    return graph.edges.some((e) => e.kind === kind && e.source === source && e.target === target);
}

function inherits(source, target) {
    assert.ok(hasEdge('inherits', source, target), `expected inherits ${source} -> ${target}`);
}

// 1. unique bare name
inherits('class:derived.h:Derived', 'class:base.h:Base');

// 2. namespace-qualified base name
inherits('class:qualified.h:b::Box', 'class:qualified.h:a::Shape');

// 3. the enclosing namespace wins over the other `Shape`
inherits('class:ctx.h:b::Box', 'class:ctx.h:b::Shape');
assert.ok(!hasEdge('inherits', 'class:ctx.h:b::Box', 'class:ctx.h:a::Shape'), 'the other namespace must not be picked');

// 4. two identical qnames, both visible: the first candidate wins
inherits('class:ord_user.cpp:n::Box', 'class:ord_a.h:n::Shape');
assert.ok(!hasEdge('inherits', 'class:ord_user.cpp:n::Box', 'class:ord_b.h:n::Shape'));

// 5. only the visible one is taken
inherits('class:vis_user.cpp:n::Box', 'class:vis_one.h:n::Shape');
assert.ok(!hasEdge('inherits', 'class:vis_user.cpp:n::Box', 'class:vis_two.h:n::Shape'));

// 6. suffix match restricted to what the file can see
inherits('class:suf_user.cpp:Box', 'class:suf_x.h:p::Shape');
assert.ok(!hasEdge('inherits', 'class:suf_user.cpp:Box', 'class:suf_y.h:q::Shape'));

// 7 + 8. still ambiguous: no edge is invented
assert.ok(!graph.edges.some((e) => e.kind === 'inherits' && e.source === 'class:amb_user.cpp:Amb'));
assert.ok(!graph.edges.some((e) => e.kind === 'inherits' && e.source === 'class:hidden_user.cpp:Hidden'));

// 9. an out-of-class method definition finds its class
const area = node('method:shape.h:geo::Circle::area');
assert.strictEqual(area.parent, 'class:shape.h:geo::Circle');
assert.strictEqual(area.defFile, 'shape.cpp');

// 10. `new Widget()` resolves to the class, and its constructor is the call target
assert.ok(hasEdge('type-use', 'function:ctor.cpp:geo::make', 'class:ctor.h:geo::Widget'));
assert.ok(hasEdge('call', 'function:ctor.cpp:geo::make', 'method:ctor.h:geo::Widget::Widget'));

console.log('class-resolve.test.js: all assertions passed');
