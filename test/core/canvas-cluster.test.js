// test/core/canvas-cluster.test.js
// The L0 clustered layout is pure JS (no React Flow), so it is tested here:
// cycles must not hang, blocks must not overlap, and cross-block edges aggregate.
const assert = require('assert');
const path = require('path');

const cluster = require(path.join(__dirname, '..', '..', 'media', 'canvas', 'cluster.js'));
const { clusterLayout, aggregateEdges, clusterIdOf } = cluster;

function node(sym, group, label) {
    return {
        sym,
        label: label || sym,
        ancestors: group ? [{ level: 1, id: group, title: '块 ' + group }] : [],
    };
}

// --- cycles must terminate (regression: depth-relaxation looped forever) ---
{
    const nodes = [node('a:n:a', 'g1'), node('b:n:b', 'g1')];
    const edges = [{ from: 'a:n:a', to: 'b:n:b' }, { from: 'b:n:b', to: 'a:n:a' }];
    const started = Date.now();
    const { positions } = clusterLayout(nodes, edges);
    assert.ok(Date.now() - started < 1000, 'cyclic graph must not hang');
    assert.strictEqual(positions.size, 2);
    console.log('ok - cyclic block layout terminates');
}

// --- empty / single node ---
{
    assert.strictEqual(clusterLayout([], []).positions.size, 0);
    const one = clusterLayout([node('a:n:a', 'g1')], []);
    assert.strictEqual(one.positions.size, 1);
    assert.strictEqual(one.clusters.length, 1);
    console.log('ok - empty and single-node layouts');
}

// --- ungrouped nodes land in one box ---
{
    const nodes = [node('a:n:a'), node('b:n:b')];
    const { clusters } = clusterLayout(nodes, [{ from: 'a:n:a', to: 'b:n:b' }]);
    assert.strictEqual(clusters.length, 1);
    assert.strictEqual(clusters[0].id, '__ungrouped');
    assert.strictEqual(clusters[0].count, 2);
    console.log('ok - ungrouped nodes share one box');
}

// --- blocks do not overlap, and are ordered left to right ---
{
    const nodes = [
        node('a:n:a', 'g1'), node('b:n:b', 'g1'),
        node('c:n:c', 'g2'), node('d:n:d', 'g2'),
    ];
    const { clusters } = clusterLayout(nodes, []);
    assert.strictEqual(clusters.length, 2);
    const [first, second] = clusters;
    assert.ok(second.x >= first.x + first.width, 'second block starts after the first one');
    console.log('ok - blocks are laid out without overlap');
}

// --- cross-block edges aggregate, same-block edges stay detailed ---
{
    const nodes = [
        node('a:n:a', 'g1'), node('b:n:b', 'g1'),
        node('c:n:c', 'g2'),
    ];
    const edges = [
        { from: 'a:n:a', to: 'b:n:b', kind: 'manual' },
        { from: 'a:n:a', to: 'c:n:c' },
        { from: 'b:n:b', to: 'c:n:c' },
    ];
    const { intra, aggregates } = aggregateEdges(nodes, edges);
    assert.strictEqual(intra.length, 1, 'the same-block edge stays a detail');
    assert.strictEqual(aggregates.length, 1, 'both cross-block edges become one bundle');
    assert.strictEqual(aggregates[0].count, 2);
    assert.strictEqual(aggregates[0].fromCluster, 'g1');
    assert.strictEqual(aggregates[0].toCluster, 'g2');
    console.log('ok - cross-block edges aggregate while same-block edges stay');
}

// --- a user-drawn edge (it carries ports) is never folded into a bundle ---
{
    const nodes = [node('a:n:a', 'g1'), node('c:n:c', 'g2')];
    const edges = [{ from: 'a:n:a', to: 'c:n:c', fromHandle: 'r', toHandle: 'l' }];
    const { intra, aggregates } = aggregateEdges(nodes, edges, {
        keepIndividual: (edge) => Boolean(edge.fromHandle || edge.toHandle),
    });
    assert.strictEqual(aggregates.length, 0, 'a drawn edge is not a statistic');
    assert.strictEqual(intra.length, 1);
    console.log('ok - user-drawn edges stay individual');
}

// --- labelled (hand-drawn) cross-block edges are kept as individual edges ---
{
    const nodes = [node('a:n:a', 'g1'), node('c:n:c', 'g2')];
    const edges = [{ from: 'a:n:a', to: 'c:n:c', kind: 'manual', label: 'dispatch' }];
    const { intra, aggregates } = aggregateEdges(nodes, edges, {
        keepIndividual: (edge) => edge.kind === 'manual' && typeof edge.label === 'string',
    });
    assert.strictEqual(intra.length, 1, 'a labelled manual edge is not swallowed');
    assert.strictEqual(aggregates.length, 0);
    console.log('ok - labelled manual edges survive aggregation');
}

// --- a block with no internal edges is laid out as a grid, not one tall column ---
{
    const nodes = Array.from({ length: 12 }, (_, i) => node('x' + i + ':n:x', 'g1'));
    const { clusters, positions } = clusterLayout(nodes, []);
    assert.strictEqual(clusters.length, 1);
    const ys = new Set([...positions.values()].map((p) => p.y));
    assert.ok(ys.size <= 8, 'isolated nodes wrap instead of forming one 12-row column');
    console.log('ok - isolated nodes wrap into a grid');
}

// --- clusterIdOf falls back to __ungrouped ---
{
    assert.strictEqual(clusterIdOf({ ancestors: [] }), '__ungrouped');
    assert.strictEqual(clusterIdOf({ ancestors: [{ level: 1, id: 'g9' }] }), 'g9');
    console.log('ok - clusterIdOf fallback');
}

// --- neighbourhood (focus mode) ---
{
    const { neighbourhood } = cluster;
    const edges = [
        { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' },
        { from: 'c', to: 'a' }, // cycle
    ];
    assert.deepStrictEqual([...neighbourhood(edges, ['a'], 1)].sort(), ['a', 'b', 'c']);
    assert.deepStrictEqual([...neighbourhood(edges, ['a'], 2)].sort(), ['a', 'b', 'c', 'd']);
    assert.strictEqual(neighbourhood(edges, [], 2).size, 0);
    assert.deepStrictEqual([...neighbourhood(edges, ['a'], 0)], ['a']);
    console.log('ok - neighbourhood expands hops and survives cycles');
}

// --- port sides (which handle an edge uses) ---
{
    const ports = require(path.join(__dirname, '..', '..', 'media', 'canvas', 'ports.js'));
    const rect = (x, y) => ({ x, y, width: 228, height: 84 });
    assert.deepStrictEqual(ports.portSides(rect(0, 0), rect(400, 0)), { from: 'r', to: 'l' });
    assert.deepStrictEqual(ports.portSides(rect(400, 0), rect(0, 0)), { from: 'l', to: 'r' });
    assert.deepStrictEqual(ports.portSides(rect(0, 0), rect(0, 300)), { from: 'b', to: 't' });
    assert.deepStrictEqual(ports.portSides(rect(0, 300), rect(0, 0)), { from: 't', to: 'b' });
    // Diagonal: the dominant axis wins, so a target below-left still uses the horizontal sides
    // when dx dominates.
    assert.deepStrictEqual(ports.portSides(rect(0, 0), rect(-500, 100)), { from: 'l', to: 'r' });
    console.log('ok - portSides picks the nearest side pair');
}

// --- bidirectional bundles merge ---
{
    const { mergeBidirectional } = cluster;
    const merged = mergeBidirectional([
        { id: 'a', fromCluster: 'g1', toCluster: 'g2', from: 'x', to: 'y', count: 9 },
        { id: 'b', fromCluster: 'g2', toCluster: 'g1', from: 'y', to: 'z', count: 8 },
    ]);
    assert.strictEqual(merged.length, 1);
    assert.strictEqual(merged[0].primary.count, 9);
    assert.strictEqual(merged[0].reverse.count, 8);
    console.log('ok - reverse bundles merge into one');
}

// --- folding a band keeps cross-band edges alive on a stub ---
{
    const { foldGraph } = cluster;
    const nodes = [
        { sym: 'a:f:a', band: { id: 'g1', title: 'A' }, label: 'a' },
        { sym: 'a:f:b', band: { id: 'g1', title: 'A' }, label: 'b' },
        { sym: 'a:f:c', band: { id: 'g2', title: 'B' }, label: 'c' },
    ];
    const edges = [
        { from: 'a:f:a', to: 'a:f:b' }, // internal to folded band -> disappears
        { from: 'a:f:a', to: 'a:f:c' }, // crosses -> remapped onto the stub
        { from: 'a:f:b', to: 'a:f:c' },
    ];
    const folded = foldGraph(nodes, edges, ['g1'], new Map());
    assert.strictEqual(folded.nodes.length, 1, 'only the visible band node stays');
    assert.strictEqual(folded.stubs.length, 1);
    assert.strictEqual(folded.stubs[0].sym, 'band:g1');
    assert.strictEqual(folded.stubs[0].memberCount, 2);
    assert.strictEqual(folded.edges.length, 2, 'internal edge dropped, cross edges remapped');
    assert.ok(folded.edges.every((edge) => edge.from !== 'a:f:a' && edge.from !== 'a:f:b'));
    // No dangling endpoint: every endpoint is either a kept node or the stub.
    const known = new Set([...folded.nodes.map((n) => n.sym), ...folded.stubs.map((s) => s.sym)]);
    assert.ok(folded.edges.every((edge) => known.has(edge.from) && known.has(edge.to)));
    console.log('ok - foldGraph keeps cross-band edges and never dangles');
}


// --- a single cross-block edge stays a real (solid) edge ---
{
    const nodes = [node('a:n:a', 'g1'), node('c:n:c', 'g2')];
    const edges = [{ from: 'a:n:a', to: 'c:n:c' }];
    const { intra, aggregates } = aggregateEdges(nodes, edges);
    assert.strictEqual(aggregates.length, 0, 'one edge is not a bundle');
    assert.strictEqual(intra.length, 1, 'the single edge is drawn as itself');
    console.log('ok - a single cross-block edge is not aggregated');
}
