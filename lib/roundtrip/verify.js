// Repeatable acceptance runner for the structural round-trip task.
//
// Every check rebuilds the pipeline from the same fixed sample; nothing here
// relies on a cache, call order or state left by a previous request. The CLI
// wrapper (scripts/verify-style-roundtrip.js) prints one line per record and
// a final SUMMARY JSON line, and exits non-zero when any record is `failure`.
//
// Status vocabulary (same convention as the other csstree feedback verifiers):
//   complete - a required property held (including repeated runs)
//   stop     - an illegal tree was rejected at a locatable boundary and the
//              last valid result was retained; this is the expected stop
//   failure  - a contract violation, mismatch or unexpected error
import assert from 'node:assert/strict';
import { parse, generate } from '../index.js';
import { createFixedRoundTripStore } from './RoundTripStore.js';
import { toNodeTable, assertTableMatches } from './node-table.js';
import { FIXED_NODE_TABLE } from './fixed-table.js';
import {
    FIXED_CSS,
    FIXED_SAMPLE_ID,
    NEXT_STYLE_CSS,
    NEXT_STYLE_ID,
    ORDINARY_SAMPLES,
    ILLEGAL_TREE,
    ILLEGAL_TREE_EXPECTED_ERROR,
    VERIFY_ROUNDS
} from './fixed-sample.js';
import { assertFixedConstructs, collectCommentValues, toArray } from './fixed-inspect.js';

function pushRecord(results, status, sample, detail) {
    results.push({ status, sample, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
}

function runCheck(results, sample, fn) {
    try {
        const detail = fn();
        pushRecord(results, 'complete', sample, detail || 'ok');
        return true;
    } catch (error) {
        const offset = Number.isInteger(error.offset) ? ` (offset ${error.offset})` : '';
        pushRecord(results, 'failure', sample, `${error.message}${offset}`);
        return false;
    }
}

function colorDeclaration(tree) {
    const rule = toArray(tree.children)[0];
    return toArray(rule.block.children).find(node => node.type === 'Declaration' && node.property === 'color');
}

function runLifecycleRounds(rounds) {
    const problems = [];
    let illegalRejections = 0;
    let retainedReferences = 0;
    let correctedRetries = 0;
    let nextIsolated = 0;

    for (let round = 0; round < rounds; round++) {
        const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });

        // --- L1: the fixed sample is published and matches the table ---
        const initial = store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });
        if (initial.status !== 'complete') {
            problems.push(`round ${round}: fixed publish failed: ${JSON.stringify(initial.error)}`);
            continue;
        }

        const goodShared = store.readShared(FIXED_SAMPLE_ID);
        const goodTableJson = JSON.stringify(store.tableOf(FIXED_SAMPLE_ID));

        // --- Illegal tree on the SAME id must not overwrite the good result ---
        const illegal = store.submit({ id: FIXED_SAMPLE_ID, tree: ILLEGAL_TREE });
        if (illegal.status === 'failed' && illegal.error.message.includes(ILLEGAL_TREE_EXPECTED_ERROR)) {
            illegalRejections++;
        } else {
            problems.push(`round ${round}: illegal tree outcome unexpected: ${JSON.stringify(illegal)}`);
        }

        if (illegal.retained === true) {
            retainedReferences++;
        } else {
            problems.push(`round ${round}: failed submit did not report the retained last-good entry`);
        }

        if (store.readShared(FIXED_SAMPLE_ID) !== goodShared) {
            problems.push(`round ${round}: the cached canonical tree reference was replaced by a failed request`);
        }

        if (JSON.stringify(store.tableOf(FIXED_SAMPLE_ID)) !== goodTableJson) {
            problems.push(`round ${round}: the published table changed after the illegal request`);
        }

        if (store.size !== 1) {
            problems.push(`round ${round}: store should hold exactly one entry, got ${store.size}`);
        }

        // --- Correction then retry: the valid fixed sample is published again ---
        const retry = store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });
        if (retry.status !== 'complete') {
            problems.push(`round ${round}: corrected retry failed: ${JSON.stringify(retry.error)}`);
        } else {
            correctedRetries++;
        }

        if (store.revisionOf(FIXED_SAMPLE_ID) !== 2) {
            problems.push(`round ${round}: expected revision 2 after one failed attempt, got ${store.revisionOf(FIXED_SAMPLE_ID)}`);
        }

        try {
            assertTableMatches(FIXED_NODE_TABLE, store.tableOf(FIXED_SAMPLE_ID), `round ${round} retry`);
        } catch (error) {
            problems.push(`round ${round}: retry table mismatch: ${error.message}`);
        }

        // --- L2: a small style goes red -> illegal -> corrected blue ---
        const correctionId = 'correction-retry-case';
        const v1 = store.submit({ id: correctionId, css: 'a { color: red; }' });
        if (v1.status !== 'complete') {
            problems.push(`round ${round}: correction-case v1 failed`);
            continue;
        }

        const v1Shared = store.readShared(correctionId);
        const illegalV1 = store.submit({ id: correctionId, tree: ILLEGAL_TREE });
        if (illegalV1.status !== 'failed' || !illegalV1.error.message.includes(ILLEGAL_TREE_EXPECTED_ERROR)) {
            problems.push(`round ${round}: correction-case illegal outcome unexpected`);
        }

        if (store.readShared(correctionId) !== v1Shared) {
            problems.push(`round ${round}: correction-case last-good tree was overwritten`);
        }

        const stillRed = colorDeclaration(store.read(correctionId));
        if (!stillRed || stillRed.value.children.toArray()[0].name !== 'red') {
            problems.push(`round ${round}: last-good correction-case no longer reports red`);
        }

        const corrected = store.submit({ id: correctionId, css: 'a { color: blue; }' });
        if (corrected.status !== 'complete') {
            problems.push(`round ${round}: corrected blue publish failed: ${JSON.stringify(corrected.error)}`);
        } else {
            const blue = colorDeclaration(store.read(correctionId));
            if (!blue || blue.value.children.toArray()[0].name !== 'blue') {
                problems.push(`round ${round}: corrected retry did not publish blue`);
            }
        }

        // --- L3: the next style starts from a clean boundary ---
        const next = store.submit({ id: NEXT_STYLE_ID, css: NEXT_STYLE_CSS });
        if (next.status !== 'complete') {
            problems.push(`round ${round}: next style failed: ${JSON.stringify(next.error)}`);
        } else {
            nextIsolated++;
        }

        const nextTableJson = JSON.stringify(store.tableOf(NEXT_STYLE_ID));
        for (const marker of ['fixed tree:', '--brand-color', '--color-primary', 'nested-item', 'escaped', 'IllegalNode']) {
            if (nextTableJson.includes(marker)) {
                problems.push(`round ${round}: next style inherited temporary/fixed marker "${marker}"`);
            }
        }

        if (store.size !== 3) {
            problems.push(`round ${round}: expected 3 published entries (fixed, correction, next), got ${store.size}`);
        }
    }

    if (problems.length > 0) {
        return {
            status: 'failure',
            sample: 'lifecycle:last-good-retry-isolation',
            detail: problems.slice(0, 6).join(' | ')
        };
    }

    return {
        status: 'stop',
        sample: 'lifecycle:last-good-retry-isolation',
        detail: `${rounds} rounds: illegal tree rejected at generator with "${ILLEGAL_TREE_EXPECTED_ERROR}" ` +
            `(${illegalRejections}/${rounds}); last-good reference/table retained (${retainedReferences}/${rounds}); ` +
            `corrected retry published (${correctedRetries}/${rounds}); red->illegal->blue retry ok; ` +
            `next style isolated (${nextIsolated}/${rounds})`
    };
}

export function runRoundTripVerification(options = {}) {
    const rounds = options.rounds || VERIFY_ROUNDS;
    const results = [];

    // Gate 1a: the fixed tree's second parse equals the independent table,
    // for both the direct pipeline and fresh cache stores per round.
    runCheck(results, 'fixed-node-table', () => {
        const first = parse(FIXED_CSS, { comments: true });
        assertFixedConstructs(first, 'first parse of fixed sample');

        const generated = generate(first);
        const second = parse(generated, { comments: true });
        assertFixedConstructs(second, 'second parse of generated CSS');

        assertTableMatches(FIXED_NODE_TABLE, toNodeTable(second), 'second parse vs independent table');
        assertTableMatches(FIXED_NODE_TABLE, toNodeTable(first), 'first parse vs independent table');

        for (let round = 0; round < rounds; round++) {
            const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
            const result = store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });
            assert.equal(result.status, 'complete', `store round ${round}: ${JSON.stringify(result.error)}`);
            assertTableMatches(FIXED_NODE_TABLE, store.tableOf(FIXED_SAMPLE_ID), `store round ${round}`);
        }

        return `full table (${Object.keys(FIXED_NODE_TABLE).length} top key) matches first+second parse; ` +
            `construct assertions passed; ${rounds} fresh-store rounds`;
    });

    // The headline loss being repaired: comments survive only with the opt-in.
    runCheck(results, 'comment-roundtrip', () => {
        const withComments = parse(FIXED_CSS, { comments: true });
        assert.deepEqual(collectCommentValues(withComments), [
            ' fixed tree: stylesheet header comment ',
            ' fixed tree: at-rule block comment ',
            ' fixed tree: before custom properties ',
            ' fixed tree: between declarations ',
            ' fixed tree: nested rule comment ',
            ' fixed tree: rule block tail comment ',
            ' fixed tree: custom block comment ',
            ' fixed tree: stylesheet footer comment '
        ]);

        const regenerated = generate(withComments);
        const reparsed = parse(regenerated, { comments: true });
        assert.deepEqual(collectCommentValues(reparsed), collectCommentValues(withComments));

        const legacy = parse(FIXED_CSS, {});
        assert.equal(collectCommentValues(legacy).length, 0, 'default parse must keep dropping ordinary comments');

        return '8/8 ordered comments survive generate->reparse with comments:true; default parse still omits them';
    });

    // Cache hit: two consumers see the same structure; clones are isolated.
    runCheck(results, 'two-consumers-cache-hit', () => {
        const store = createFixedRoundTripStore({ fixedTable: FIXED_NODE_TABLE });
        const published = store.submit({ id: FIXED_SAMPLE_ID, css: FIXED_CSS });
        assert.equal(published.status, 'complete', JSON.stringify(published.error));

        const consumerA = store.read(FIXED_SAMPLE_ID);
        const consumerB = store.read(FIXED_SAMPLE_ID);
        const sharedA = store.readShared(FIXED_SAMPLE_ID);
        const sharedB = store.readShared(FIXED_SAMPLE_ID);

        assert.equal(sharedA, sharedB, 'cache hit must return the same canonical tree reference');
        assertTableMatches(FIXED_NODE_TABLE, toNodeTable(consumerA), 'consumer A');
        assertTableMatches(FIXED_NODE_TABLE, toNodeTable(consumerB), 'consumer B');
        assertTableMatches(FIXED_NODE_TABLE, toNodeTable(sharedA), 'shared cached tree');
        assert.notEqual(consumerA, consumerB, 'defensive reads must be independent graphs');

        const mediaRule = toArray(toArray(consumerA.children)[1].block.children)[1];
        const emptyDecl = toArray(mediaRule.block.children)
            .find(node => node.type === 'Declaration' && node.property === 'empty-decl');
        emptyDecl.property = 'mutated-by-consumer-a';

        const freshRead = store.read(FIXED_SAMPLE_ID);
        const freshMediaRule = toArray(toArray(freshRead.children)[1].block.children)[1];
        const freshEmpty = toArray(freshMediaRule.block.children)
            .find(node => node.type === 'Declaration' && node.property === 'empty-decl');
        assert.equal(freshEmpty.property, 'empty-decl', 'consumer A mutation must not reach the cache or consumer B');

        return 'shared reference identical on hit; A/B clones both match table; clone mutation stays local';
    });

    // Compatibility: ordinary complete styles (no custom blocks) stay stable
    // through the default generation/parsing entry points.
    ORDINARY_SAMPLES.forEach((css, index) => {
        runCheck(results, `ordinary-generation#${index + 1}`, () => {
            const ast1 = parse(css);
            const generated1 = generate(ast1);
            const ast2 = parse(generated1);
            const generated2 = generate(ast2);

            assert.equal(generated2, generated1, 'generate(parse(css)) must be generation-idempotent');
            assert.deepEqual(toNodeTable(ast1), toNodeTable(ast2), 'ordinary sample structure drift');

            return `${css.length} chars input -> ${generated1.length} chars generated; stable`;
        });
    });

    // Lock the deliberate historical handling of non-& nested rules so the
    // comment/round-trip work does not silently change that contract.
    runCheck(results, 'compatibility:bare-nesting-contract', () => {
        const bare = parse('.outer { color: black; .inner { color: blue; } color: gray; }');
        const bareRule = toArray(bare.children)[0];
        const bareKids = toArray(bareRule.block.children);
        assert.ok(bareKids.some(node => node.type === 'Raw'), 'bare nested rule keeps Raw recovery');
        assert.equal(bareKids.filter(node => node.type === 'Rule').length, 0, 'non-& nested rule is not a Rule node');

        const ampersand = parse('.outer { color: black; & .inner { color: blue; } color: gray; }');
        const ampRule = toArray(ampersand.children)[0];
        const ampKids = toArray(ampRule.block.children).map(node => node.type);
        assert.deepEqual(ampKids, ['Declaration', 'Rule', 'Declaration']);

        return 'bare nested rules keep the documented Raw recovery; & nesting keeps Declaration/Rule/Declaration order';
    });

    // Gate 2: atomic publish, last-good retention, correction retry, isolation.
    results.push(runLifecycleRounds(rounds));

    const counts = { complete: 0, stop: 0, failure: 0 };
    for (const result of results) {
        counts[result.status] = (counts[result.status] || 0) + 1;
    }

    const summary = {
        rounds,
        checks: results.length,
        complete: counts.complete,
        stop: counts.stop,
        failure: counts.failure,
        failures: counts.failure,
        status: counts.failure === 0 ? 'complete' : 'failure'
    };

    return { results, summary };
}
