import assert from 'assert';
import { parse, generate } from 'css-tree';
import walk from '../walker/index.js';

import {
    FIXED_CSS,
    FIXED_SAMPLE_ID,
    NEXT_STYLE_CSS,
    NEXT_STYLE_ID,
    ORDINARY_SAMPLES,
    ILLEGAL_TREE,
    ILLEGAL_TREE_EXPECTED_ERROR,
    FIXED_NODE_TABLE,
    RoundTripStore,
    createFixedRoundTripStore,
    toNodeTable,
    assertTableMatches,
    assertFixedConstructs,
    collectCommentValues,
    runRoundTripVerification
} from '../roundtrip/index.js';

const toArray = list => (list && typeof list.toArray === 'function' ? list.toArray() : Array.isArray(list) ? list : []);

const colorIdentName = tree => {
    const rule = toArray(tree.children)[0];
    const color = toArray(rule.block.children).find(node => node.type === 'Declaration' && node.property === 'color');
    return toArray(color.value.children)[0].name;
};

describe('style structural round-trip (UID 69)', () => {
    describe('parse({ comments: true })', () => {
        it('keeps the historical default: ordinary comments omitted, top-level bang comment kept', () => {
            const ast = parse('/* ordinary */\n/*! keep me */\n.a { color: red; }');
            const top = toArray(ast.children);

            assert.equal(top.length, 2);
            assert.equal(top[0].type, 'Comment');
            assert.equal(top[0].value, '! keep me ');
            assert.equal(top[1].type, 'Rule');
        });

        it('preserves ordered Comment nodes in stylesheet, block and declarationList contexts', () => {
            const sheet = parse('/* s */\n.a { /* b */ color: red; }', { comments: true });
            const sheetKids = toArray(sheet.children);
            assert.deepEqual(sheetKids.map(node => node.type), ['Comment', 'Rule']);
            assert.equal(sheetKids[0].value, ' s ');

            const ruleBlock = toArray(sheetKids[1].block.children);
            assert.deepEqual(ruleBlock.map(node => node.type), ['Comment', 'Declaration']);
            assert.equal(ruleBlock[0].value, ' b ');

            const block = parse('{ /* block-c */ a: 1; }', { context: 'block', comments: true });
            assert.deepEqual(toArray(block.children).map(node => node.type), ['Comment', 'Declaration']);

            const declList = parse('a: 1; /* list-c */ b: 2;', { context: 'declarationList', comments: true });
            assert.deepEqual(
                toArray(declList.children).map(node => node.type),
                ['Declaration', 'Comment', 'Declaration']
            );
        });

        it('round-trips comment nodes through generate() and a second parse', () => {
            const css = '.a { /* c1 */ color: red; /* c2 */ }';
            const first = parse(css, { comments: true });
            const generated = generate(first);
            const second = parse(generated, { comments: true });

            assert.deepEqual(collectCommentValues(first), [' c1 ', ' c2 ']);
            assert.deepEqual(collectCommentValues(second), [' c1 ', ' c2 ']);
            assert.equal(generate(second), generated);
        });
    });

    describe('fixed sample vs the independent node table', () => {
        let first;
        let second;
        let generated;

        before(() => {
            first = parse(FIXED_CSS, { comments: true });
            generated = generate(first);
            second = parse(generated, { comments: true });
        });

        it('the first parse satisfies every explicit construct assertion', () => {
            assertFixedConstructs(first, 'first parse');
        });

        it('the second parse of the generator output satisfies every construct assertion', () => {
            assertFixedConstructs(second, 'second parse');
        });

        it('the second parse deep-matches the frozen independent node table', () => {
            assertTableMatches(FIXED_NODE_TABLE, toNodeTable(second), 'second parse');
        });

        it('the first parse deep-matches the frozen independent node table', () => {
            assertTableMatches(FIXED_NODE_TABLE, toNodeTable(first), 'first parse');
        });

        it('keeps all eight comments in document order', () => {
            assert.equal(collectCommentValues(second).length, 8);
            assert.deepEqual(collectCommentValues(second), [
                ' fixed tree: stylesheet header comment ',
                ' fixed tree: at-rule block comment ',
                ' fixed tree: before custom properties ',
                ' fixed tree: between declarations ',
                ' fixed tree: nested rule comment ',
                ' fixed tree: rule block tail comment ',
                ' fixed tree: custom block comment ',
                ' fixed tree: stylesheet footer comment '
            ]);
        });

        it('preserves the escaped identifier with its raw backslash sequence', () => {
            const mediaRule = toArray(toArray(second.children)[1].block.children)[1];
            const selector = toArray(toArray(mediaRule.prelude.children)[0].children);
            const classSelector = selector.find(node => node.type === 'ClassSelector');
            assert.equal(classSelector.name, 'escaped\\:sample');
        });

        it('keeps function nodes in source order', () => {
            const names = [];
            walk(second, node => {
                if (node.type === 'Function') {
                    names.push(node.name);
                }
            });
            assert.deepEqual(names, ['rgb', 'linear-gradient']);
        });

        it('keeps the @theme custom-property block', () => {
            const theme = toArray(second.children)[2];
            assert.equal(theme.type, 'Atrule');
            assert.equal(theme.name, 'theme');
            const decls = toArray(theme.block.children).filter(node => node.type === 'Declaration');
            assert.deepEqual(decls.map(node => node.property), ['--color-primary', '--space-2']);
            assert.equal(decls[0].value.type, 'Raw');
            assert.equal(decls[0].value.value, ' #0066cc');
        });

        it('keeps the empty declaration as a Declaration with zero value children', () => {
            const mediaRule = toArray(toArray(second.children)[1].block.children)[1];
            const empty = toArray(mediaRule.block.children)
                .find(node => node.type === 'Declaration' && node.property === 'empty-decl');
            assert.ok(empty);
            assert.equal(empty.value.type, 'Value');
            assert.equal(toArray(empty.value.children).length, 0);
        });

        it('is deterministic across five repeated parses of the generated CSS', () => {
            const baseline = JSON.stringify(toNodeTable(second));

            for (let i = 0; i < 5; i++) {
                const reparsed = parse(generated, { comments: true });
                assert.equal(JSON.stringify(toNodeTable(reparsed)), baseline);
            }
        });
    });

    describe('RoundTripStore state lifecycle', () => {
        it('publishes the fixed sample only after table validation', () => {
            const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            const result = store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });

            assert.equal(result.status, 'complete');
            assert.equal(store.size, 1);
            assertTableMatches(FIXED_NODE_TABLE, store.tableOf(FIXED_SAMPLE_ID));
        });

        it('lets two consumers read equal tables and share the cache-hit reference', () => {
            const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });

            const consumerA = store.read(FIXED_SAMPLE_ID);
            const consumerB = store.read(FIXED_SAMPLE_ID);

            assert.notEqual(consumerA, consumerB);
            assert.deepEqual(toNodeTable(consumerA), toNodeTable(consumerB));
            assertTableMatches(FIXED_NODE_TABLE, toNodeTable(consumerA));
            assert.equal(store.readShared(FIXED_SAMPLE_ID), store.readShared(FIXED_SAMPLE_ID));
        });

        it('keeps defensive consumer clones isolated from the cache and each other', () => {
            const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });

            const consumer = store.read(FIXED_SAMPLE_ID);
            const mediaRule = toArray(toArray(consumer.children)[1].block.children)[1];
            const empty = toArray(mediaRule.block.children)
                .find(node => node.type === 'Declaration' && node.property === 'empty-decl');
            empty.property = 'mutated';

            const fresh = store.read(FIXED_SAMPLE_ID);
            const freshRule = toArray(toArray(fresh.children)[1].block.children)[1];
            const freshEmpty = toArray(freshRule.block.children)
                .find(node => node.type === 'Declaration' && node.property === 'empty-decl');
            assert.equal(freshEmpty.property, 'empty-decl');
        });

        it('an illegal tree on the same id returns a locatable failure and keeps the last good tree', () => {
            const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });

            const goodReference = store.readShared(FIXED_SAMPLE_ID);
            const goodTable = JSON.stringify(store.tableOf(FIXED_SAMPLE_ID));

            const bad = store.submit({ id: FIXED_SAMPLE_ID, tree: ILLEGAL_TREE });

            assert.equal(bad.status, 'failed');
            assert.equal(bad.error.message, ILLEGAL_TREE_EXPECTED_ERROR);
            assert.equal(bad.retained, true);
            assert.equal(store.readShared(FIXED_SAMPLE_ID), goodReference);
            assert.equal(JSON.stringify(store.tableOf(FIXED_SAMPLE_ID)), goodTable);
            assert.equal(store.size, 1);
        });

        it('retries the corrected sample and publishes a new revision with the same table', () => {
            const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });
            store.submit({ id: FIXED_SAMPLE_ID, tree: ILLEGAL_TREE });

            const retry = store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });

            assert.equal(retry.status, 'complete');
            assert.equal(store.revisionOf(FIXED_SAMPLE_ID), 2);
            assert.equal(store.size, 1);
            assertTableMatches(FIXED_NODE_TABLE, store.tableOf(FIXED_SAMPLE_ID));
        });

        it('supports the red -> illegal -> corrected blue retry sequence', () => {
            const store = new RoundTripStore();
            const id = 'correction-retry-case';

            assert.equal(store.submit({ id, css: 'a { color: red; }' }).status, 'complete');
            const redReference = store.readShared(id);

            const bad = store.submit({ id, tree: ILLEGAL_TREE });
            assert.equal(bad.status, 'failed');
            assert.equal(store.readShared(id), redReference);

            const redTree = store.read(id);
            assert.equal(colorIdentName(redTree), 'red');

            const fixed = store.submit({ id, css: 'a { color: blue; }' });
            assert.equal(fixed.status, 'complete');

            const blueTree = store.read(id);
            assert.equal(colorIdentName(blueTree), 'blue');
        });

        it('the next style does not inherit fixed-sample or temporary illegal nodes', () => {
            const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });
            store.submit({ id: FIXED_SAMPLE_ID, tree: ILLEGAL_TREE });

            const next = store.submit({ id: NEXT_STYLE_ID, css: NEXT_STYLE_CSS });
            assert.equal(next.status, 'complete');

            const tableJson = JSON.stringify(store.tableOf(NEXT_STYLE_ID));
            for (const marker of ['fixed tree:', '--brand-color', '--color-primary', 'nested-item', 'escaped', 'IllegalNode']) {
                assert.ok(!tableJson.includes(marker), `next style must not contain ${marker}`);
            }

            const nextTree = store.readShared(NEXT_STYLE_ID);
            assert.deepEqual(toArray(nextTree.children).map(node => node.type), ['Comment', 'Rule', 'Rule', 'Atrule']);
            assert.equal(store.size, 2);
        });

        it('rejects malformed submit requests with a returned failure instead of throwing', () => {
            const store = new RoundTripStore();
            const result = store.submit({});
            assert.equal(result.status, 'failed');
            assert.equal(store.size, 0);
            assert.throws(() => store.read('missing'), /No published style tree/);
        });

        it('fresh stores and reset() do not share published state', () => {
            const first = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            first.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });
            assert.equal(first.size, 1);

            const second = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            assert.equal(second.size, 0);
            assert.equal(second.has(FIXED_SAMPLE_ID), false);

            first.reset();
            assert.equal(first.size, 0);
            assert.equal(first.events.length, 0);
        });
    });

    describe('compatibility and repeat verification', () => {
        ORDINARY_SAMPLES.forEach((css, index) => {
            it(`ordinary sample #${index + 1} stays stable through parse/generate/parse`, () => {
                const ast1 = parse(css);
                const generated1 = generate(ast1);
                const ast2 = parse(generated1);
                const generated2 = generate(ast2);

                assert.equal(generated2, generated1);
                assert.deepEqual(toNodeTable(ast1), toNodeTable(ast2));
            });
        });

        it('preserves the historical contract that non-& nested rules use Raw recovery', () => {
            const bare = parse('.outer { color: black; .inner { color: blue; } }');
            const kids = toArray(toArray(bare.children)[0].block.children);
            assert.ok(kids.some(node => node.type === 'Raw'));
            assert.equal(kids.filter(node => node.type === 'Rule').length, 0);

            const ampersand = parse('.outer { color: black; & .inner { color: blue; } }');
            const ampKids = toArray(toArray(toArray(ampersand.children)[0].block.children)).map(node => node.type);
            assert.deepEqual(ampKids, ['Declaration', 'Rule']);
        });

        it('the in-process verification runner reports complete with zero failures', () => {
            const { results, summary } = runRoundTripVerification({ rounds: 3 });
            assert.equal(summary.failures, 0, results.filter(r => r.status === 'failure').map(r => r.detail).join('\n'));
            assert.equal(summary.status, 'complete');
            assert.ok(summary.stop >= 1, 'the expected illegal-tree stop must be recorded');
        });
    });
});
