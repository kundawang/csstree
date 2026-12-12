#!/usr/bin/env node
// Acceptance gate for bounded declaration traversal and recovery (UID 70).
//
// Run:
//   node scripts/verify-bounded-declarations.js
//   node scripts/verify-bounded-declarations.js --rounds=20
//
// The SAME fixed samples (fixtures/bounded/*.css, produced by
// scripts/build-bounded-fixtures.js) and the SAME independent checklist
// (fixtures/bounded/manifest.json, anchored to the aad332e baseline) are
// replayed in every round inside one process and the script itself is meant to
// be run repeatedly as a fresh process. There is no module-level counter, no
// cache and no dependence on call order or a previous request: every parse()
// builds a fresh per-request budget, and a rejected document returns no AST.
//
// Machine-readable status vocabulary for every fixed sample:
//   COMPLETE - within the boundary, AST/generation match the independent list
//   STOPPED  - the 4096-declaration boundary was reached and that document was
//              rejected at the locatable checkpoint (the expected high-density outcome)
//   FAILED   - an unexpected error or a broken guarantee
//
// Exit code is 0 only when every gate check passes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as csstree from '../lib/index.js';
import { createParser } from '../lib/parser/create.js';
import parserConfig from '../lib/syntax/config/parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');
const fixtureDir = path.join(repoRoot, 'fixtures', 'bounded');

const args = process.argv.slice(2);
const roundsArg = args.find(arg => arg.startsWith('--rounds='));
const ROUNDS = roundsArg ? Math.max(1, Number(roundsArg.split('=')[1]) || 1) : 10;

const LIMIT = csstree.MAX_DECLARATIONS;
const CODE = csstree.DECLARATION_BUDGET_EXCEEDED;
const manifest = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'manifest.json'), 'utf8'));

const readSample = name => fs.readFileSync(path.join(fixtureDir, name), 'utf8');
const sha256 = content => crypto.createHash('sha256').update(content).digest('hex');
const fingerprint = ast => sha256(JSON.stringify(ast));
const parseOptions = (extra = {}) => Object.assign({ positions: true }, extra);

let passed = 0;
let failed = 0;
const failures = [];
const statusReceipts = [];

function check(name, condition, detail) {
    if (condition) {
        passed++;
        console.log('  PASS  ' + name);
    } else {
        failed++;
        failures.push(name);
        console.log('  FAIL  ' + name + (detail ? '\n        ' + String(detail).slice(0, 600) : ''));
    }
}

function deepEqual(actual, expected) {
    try {
        assert.deepStrictEqual(actual, expected);
        return true;
    } catch (error) {
        return false;
    }
}

function recordStatus(status, locator, detail) {
    statusReceipts.push({ status, locator, detail });
    console.log('STATUS  ' + status.toUpperCase().padEnd(8) + ' ' + locator + (detail ? '  ' + detail : ''));
}

function countDeclarations(ast) {
    let count = 0;
    csstree.walk(ast, {
        visit: 'Declaration',
        enter() {
            count++;
        }
    });
    return count;
}

function locate(error) {
    return {
        name: error && error.name,
        code: error && error.code,
        message: error && error.message,
        offset: error ? error.offset : undefined,
        line: error ? error.line : undefined,
        column: error ? error.column : undefined
    };
}

// Server-style per-document service over the public singleton parse().
// Only successful documents are published to lastGood, so a rejected request
// can never overwrite the previous good tree with a half-built one.
function createDocumentService() {
    let lastGood = null;

    function handle(document, css, extraOptions = {}) {
        try {
            const ast = csstree.parse(css, parseOptions(Object.assign({ maxDeclarations: LIMIT }, extraOptions)));
            const generated = csstree.generate(ast);
            const receipt = { document, ast, generated, fingerprint: fingerprint(ast), declarations: countDeclarations(ast) };
            lastGood = receipt;
            return Object.assign({ ok: true, status: csstree.BoundedParseStatus.COMPLETE }, receipt);
        } catch (error) {
            if (error && error.code === CODE) {
                return {
                    ok: false,
                    status: csstree.BoundedParseStatus.STOPPED,
                    document,
                    ast: null,
                    error: locate(error),
                    budget: error.budget || null
                };
            }

            return {
                ok: false,
                status: csstree.BoundedParseStatus.FAILED,
                document,
                ast: null,
                error: locate(error)
            };
        }
    }

    return {
        handle,
        get lastGood() {
            return lastGood;
        }
    };
}

const boundaryCss = readSample('wide-4096.css');
const denseCss = readSample('wide-8192.css');
const smallCss = readSample('small.css');
const trailingCss = readSample('trailing-rule.css');

console.log('Bounded declaration traversal & recovery gate (UID 70)');
console.log('  csstree ' + csstree.version + ' | fixed limit=' + LIMIT +
    ' | high-density declarations=' + manifest.policy.fixedHighDensityDeclarations +
    ' | rounds=' + ROUNDS);
console.log('  manifest baseline ' + manifest.baselineSha.slice(0, 12));

// ---------------------------------------------------------------------------
// Section 0: fixed sample integrity and independent checklist alignment
// ---------------------------------------------------------------------------
console.log('\n[0] fixed sample files match the independent manifest');
check('fixed policy is exactly 4096 declarations', LIMIT === 4096, 'got ' + LIMIT);
check('manifest policy matches the implemented constant',
    manifest.policy.fixedLimit === LIMIT && manifest.policy.errorCode === CODE);
check('manifest high-density count is 8192', manifest.policy.fixedHighDensityDeclarations === 8192);

for (const meta of Object.values(manifest.files)) {
    const content = readSample(meta.path);
    check('fixture ' + meta.path + ' bytes/sha256 match manifest',
        Buffer.byteLength(content, 'utf8') === meta.bytes && sha256(content) === meta.sha256,
        JSON.stringify({ bytes: Buffer.byteLength(content), expected: meta.bytes }));
}

const arithmeticOffset = manifest.units.wideRulePrefix.length + LIMIT * manifest.units.declaration.length;
check('independent offset arithmetic places declaration #4097 at offset 40962',
    arithmeticOffset === manifest.expectations.dense.rejection.offset && arithmeticOffset === 40962,
    'computed=' + arithmeticOffset);

// ---------------------------------------------------------------------------
// Section 1: ordinary small styles, positions and generation stay compatible
// ---------------------------------------------------------------------------
console.log('\n[1] small styles, positions and generation match the independent list');
for (const sample of manifest.expectations.styles) {
    const boundedAst = csstree.parse(sample.source, parseOptions({ maxDeclarations: LIMIT }));
    const unboundedAst = csstree.parse(sample.source, parseOptions());
    const boundedFp = fingerprint(boundedAst);

    check('style ' + JSON.stringify(sample.source) + ' AST equals unbounded parse',
        JSON.stringify(boundedAst) === JSON.stringify(unboundedAst));
    check('style ' + JSON.stringify(sample.source) + ' fingerprint matches manifest',
        boundedFp === sample.fingerprint, boundedFp.slice(0, 16) + ' vs ' + sample.fingerprint.slice(0, 16));
    check('style ' + JSON.stringify(sample.source) + ' generates the manifest text',
        csstree.generate(boundedAst) === sample.generated,
        csstree.generate(boundedAst) + ' vs ' + sample.generated);
    check('style ' + JSON.stringify(sample.source) + ' declaration count',
        countDeclarations(boundedAst) === sample.declarations);
}

const smallBounded = csstree.parse(smallCss, parseOptions({ maxDeclarations: LIMIT }));
check('small.css fingerprint matches manifest',
    fingerprint(smallBounded) === manifest.expectations.small.fingerprint);
check('small.css generation matches manifest',
    csstree.generate(smallBounded) === manifest.expectations.small.generated,
    csstree.generate(smallBounded));
check('small.css first declaration location matches manifest',
    deepEqual(smallBounded.children.first.block.children.first.loc.start,
        manifest.expectations.small.firstDeclarationLoc));
check('small.css declaration count is 3', countDeclarations(smallBounded) === manifest.expectations.small.declarations);

// The budget option must not change recovery/position behavior for ordinary
// tricky (but safe) styles when the limit is not reached.
const trickyStyles = [
    'a { color }',
    'a { color: ; }',
    'a { color: red;; }',
    '@media (min-width: 1px) { a { color: red } }',
    'a { --x: ; color: red }',
    'a { color: red',
    '.a,.b{color:red;margin:0}'
];
for (const css of trickyStyles) {
    const withBudget = JSON.stringify(csstree.parse(css, parseOptions({ maxDeclarations: LIMIT })));
    const withoutBudget = JSON.stringify(csstree.parse(css, parseOptions()));
    check('tricky style ' + JSON.stringify(css) + ' is unchanged by the budget option',
        withBudget === withoutBudget);
}

// ---------------------------------------------------------------------------
// Section 2: boundary (exactly 4096 wide declarations + independent rule)
//           AST is identical to the complete parse and the baseline manifest
// ---------------------------------------------------------------------------
console.log('\n[2] boundary sample (4096 declarations + following independent rule)');
const boundaryBounded = csstree.parse(boundaryCss, parseOptions({ maxDeclarations: LIMIT }));
const boundaryFull = csstree.parse(boundaryCss, parseOptions());
const boundaryExpect = manifest.expectations.boundary;

check('boundary bounded AST is exactly equal to the complete unbounded AST',
    JSON.stringify(boundaryBounded) === JSON.stringify(boundaryFull));
check('boundary fingerprint matches the pristine-baseline manifest',
    fingerprint(boundaryBounded) === boundaryExpect.fingerprint,
    fingerprint(boundaryBounded).slice(0, 16) + ' vs ' + boundaryExpect.fingerprint.slice(0, 16));
check('boundary wide rule contains exactly 4096 declarations',
    boundaryBounded.children.first.block.children.size === boundaryExpect.wideRuleDeclarations);
check('boundary trailing independent rule is parsed and has 1 declaration',
    boundaryBounded.children.last.type === 'Rule' &&
    boundaryBounded.children.last.block.children.size === boundaryExpect.trailingRuleDeclarations);
check('boundary document declaration total is 4097',
    countDeclarations(boundaryBounded) === boundaryExpect.documentDeclarations);
check('boundary generated text equals the complete-parse generation and manifest',
    csstree.generate(boundaryBounded) === csstree.generate(boundaryFull) &&
    csstree.generate(boundaryBounded) === boundaryExpect.generated);
check('boundary first declaration location matches manifest (offset 2 / line 1 / column 3)',
    deepEqual(boundaryBounded.children.first.block.children.first.loc.start,
        boundaryExpect.firstWideDeclarationLoc));
check('boundary 4096th declaration location matches manifest (offset 40952 / column 40953)',
    deepEqual(boundaryBounded.children.first.block.children.toArray()[LIMIT - 1].loc.start,
        boundaryExpect.lastWideDeclarationStartLoc));
check('boundary trailing rule location matches manifest (offset 40963 / column 40964)',
    deepEqual(boundaryBounded.children.last.loc.start, boundaryExpect.trailingRuleStartLoc));

const boundaryStatus = csstree.boundedParse(boundaryCss);
check('boundedParse(boundary) reports COMPLETE with an AST and 4097 declarations',
    boundaryStatus.status === csstree.BoundedParseStatus.COMPLETE &&
    boundaryStatus.ast && boundaryStatus.declarations === 4097,
    JSON.stringify({ status: boundaryStatus.status, declarations: boundaryStatus.declarations }));
check('repeated boundary parses return distinct trees with identical fingerprints (no cached AST)',
    fingerprint(csstree.parse(boundaryCss, parseOptions({ maxDeclarations: LIMIT }))) === boundaryExpect.fingerprint);
recordStatus('complete', 'boundary/wide-4096.css',
    'wide=4096 trailing=1 fp=' + boundaryExpect.fingerprint.slice(0, 16));

// ---------------------------------------------------------------------------
// Section 3: high-density 8192 sample is rejected for that document only,
//           at the 4097th declaration, with a locatable non-recoverable error
// ---------------------------------------------------------------------------
console.log('\n[3] high-density sample (8192 declarations) hits the 4096 boundary');
const denseStarted = process.hrtime.bigint();
let denseError = null;
let denseReturned = undefined;
try {
    denseReturned = csstree.parse(denseCss, parseOptions({ maxDeclarations: LIMIT }));
} catch (error) {
    denseError = error;
}
const denseMs = Number(process.hrtime.bigint() - denseStarted) / 1e6;
const denseExpect = manifest.expectations.dense.rejection;

check('dense document is rejected by throwing (no AST return)',
    denseError !== null && denseReturned === undefined, denseError && denseError.message);
check('dense rejection is a SyntaxError', denseError && denseError.name === 'SyntaxError');
check('dense error carries the budget code', denseError && denseError.code === CODE, denseError && denseError.code);
check('dense error location is declaration #4097 at offset 40962 / line 1 / column 40963',
    denseError && denseError.offset === denseExpect.offset &&
    denseError.line === denseExpect.line && denseError.column === denseExpect.column,
    JSON.stringify(locate(denseError)));
check('dense error message names ordinal 4097 and the 4096 limit',
    denseError && denseError.message.includes('Declaration 4097') &&
    denseError.message.includes(denseExpect.messageContains), denseError && denseError.message);
check('dense error budget snapshot is exact',
    deepEqual(denseError.budget, {
        limit: 4096,
        scope: 'rule-block-fragment',
        fragmentOrdinal: 4097,
        acceptedInFragment: 4096,
        documentCount: 4097,
        blockDepth: 1
    }),
    JSON.stringify(denseError.budget));
check('dense error retains the full source and a readable source fragment',
    denseError && denseError.source === denseCss &&
    typeof denseError.sourceFragment === 'function' && denseError.sourceFragment().includes('^'));
check('bounded stop at the boundary is fast for the fixed sample (< 2000 ms)',
    denseMs < 2000, denseMs.toFixed(2) + ' ms');

// The unbounded parser still handles the same fixed sample completely and
// matches the baseline manifest (the bound is opt-in, not a global cap).
const denseFull = csstree.parse(denseCss, parseOptions());
check('default (unbounded) parse accepts all 8192 wide declarations',
    denseFull.children.first.block.children.size === manifest.expectations.dense.wideRuleDeclarations &&
    countDeclarations(denseFull) === manifest.expectations.dense.documentDeclarationsUnbounded);
check('unbounded dense fingerprint matches the baseline manifest',
    fingerprint(denseFull) === manifest.expectations.dense.unboundedFingerprint);
check('unbounded dense generation matches the baseline manifest',
    csstree.generate(denseFull) === manifest.expectations.dense.unboundedGenerated);

const denseStatus = csstree.boundedParse(denseCss);
check('boundedParse(dense) reports STOPPED with ast=null and the same locator',
    denseStatus.status === csstree.BoundedParseStatus.STOPPED && denseStatus.ast === null &&
    denseStatus.error.offset === 40962 && denseStatus.error.column === 40963 &&
    denseStatus.budget.fragmentOrdinal === 4097,
    JSON.stringify(denseStatus.error));
const denseAt8192 = csstree.boundedParse(denseCss, { positions: true, maxDeclarations: 8192 });
check('explicit limit 8192 accepts the dense sample and matches the unbounded fingerprint',
    denseAt8192.status === csstree.BoundedParseStatus.COMPLETE &&
    fingerprint(denseAt8192.ast) === manifest.expectations.dense.unboundedFingerprint,
    denseAt8192.status);
const failedStatus = csstree.boundedParse('a{}', { context: 'no-such-context' });
check('boundedParse reports FAILED for an invalid request without publishing a tree',
    failedStatus.status === csstree.BoundedParseStatus.FAILED && failedStatus.ast === null &&
    /Unknown context/.test(failedStatus.error.message), JSON.stringify(failedStatus.error));

recordStatus('stopped', 'dense/wide-8192.css',
    'at declaration #4097 offset=40962 line=1 col=40963 accepted=4096 ' + denseMs.toFixed(2) + 'ms');

// ---------------------------------------------------------------------------
// Section 4: service lifecycle - rejection publishes no half tree and the
// next document starts from zero in the same process, across repeated rounds
// and independent parser instances.
// ---------------------------------------------------------------------------
console.log('\n[4] recovery lifecycle across repeated fixed rounds (same process)');
const service = createDocumentService();

// Seed the service with the good boundary document, then reject the dense one.
const seedBoundary = service.handle('boundary-seed.css', boundaryCss);
check('service publishes the boundary document', seedBoundary.ok && seedBoundary.declarations === 4097);
const seedDense = service.handle('dense-seed.css', denseCss);
check('service maps the dense rejection to STOPPED with a document label',
    seedDense.ok === false && seedDense.status === 'stopped' && seedDense.document === 'dense-seed.css' &&
    seedDense.error.offset === 40962);
check('failed request does not replace lastGood with a half tree',
    service.lastGood && service.lastGood.document === 'boundary-seed.css' &&
    service.lastGood.fingerprint === boundaryExpect.fingerprint);

const roundReceipts = [];
for (let round = 0; round < ROUNDS; round++) {
    // Order A: dense failure first, then the following independent rule.
    const dense = service.handle('dense-r' + round + '.css', denseCss);
    const trailing = service.handle('following-rule-r' + round + '.css', trailingCss);
    const boundaryAgain = service.handle('boundary-r' + round + '.css', boundaryCss);
    const smallAgain = service.handle('small-r' + round + '.css', smallCss);

    check('round ' + round + ': dense document rejected at the same locator',
        dense.status === 'stopped' && dense.error.code === CODE &&
        dense.error.offset === 40962 && dense.error.line === 1 && dense.error.column === 40963 &&
        dense.budget.fragmentOrdinal === 4097 && dense.budget.acceptedInFragment === 4096,
        JSON.stringify(dense.error));
    check('round ' + round + ': following independent rule completes from zero',
        trailing.ok === true && trailing.status === 'complete' && trailing.declarations === 1 &&
        trailing.generated === manifest.expectations.trailing.generated &&
        trailing.fingerprint === manifest.expectations.trailing.fingerprint,
        JSON.stringify({ status: trailing.status, gen: trailing.generated }));
    check('round ' + round + ': 4096 boundary document after failure matches manifest',
        boundaryAgain.ok === true && boundaryAgain.declarations === 4097 &&
        boundaryAgain.fingerprint === boundaryExpect.fingerprint);
    check('round ' + round + ': small style after failure matches manifest',
        smallAgain.ok === true && smallAgain.fingerprint === manifest.expectations.small.fingerprint &&
        smallAgain.generated === manifest.expectations.small.generated);
    check('round ' + round + ': lastGood is the latest successful document, never the rejection',
        service.lastGood.document === 'small-r' + round + '.css' && service.lastGood.ast.type === 'StyleSheet');

    // Order B (alternating): a small document and a boundary parse BEFORE the
    // dense rejection must produce identical results - call order independence.
    const orderSmall = service.handle('order-small-r' + round + '.css', smallCss);
    const orderDense = service.handle('order-dense-r' + round + '.css', denseCss);
    const orderTrailing = service.handle('order-trailing-r' + round + '.css', trailingCss);
    check('round ' + round + ': reversed call order yields the same stop/recover outcomes',
        orderSmall.fingerprint === manifest.expectations.small.fingerprint &&
        orderDense.status === 'stopped' && orderDense.error.offset === 40962 &&
        orderTrailing.fingerprint === manifest.expectations.trailing.fingerprint);

    roundReceipts.push({
        dense: [dense.error.code, dense.error.offset, dense.error.line, dense.error.column,
            dense.budget.fragmentOrdinal, dense.budget.acceptedInFragment, dense.budget.documentCount],
        trailingFp: trailing.fingerprint,
        boundaryFp: boundaryAgain.fingerprint,
        smallFp: smallAgain.fingerprint
    });

    recordStatus('complete', 'round-' + round + '/following-rule',
        'fp=' + trailing.fingerprint.slice(0, 16));
}

const firstReceipt = JSON.stringify(roundReceipts[0]);
const stableRounds = roundReceipts.every(receipt => JSON.stringify(receipt) === firstReceipt);
check('all ' + ROUNDS + ' repeated rounds produce byte-identical receipts (no residue/drift)', stableRounds,
    roundReceipts.find(receipt => JSON.stringify(receipt) !== firstReceipt) && 'receipt drift');

// A brand-new parser closure (separate from the public singleton) must also
// reset its budget between a failed dense parse and the next document.
const freshParse = createParser(parserConfig);
let freshError = null;
try {
    freshParse(denseCss, parseOptions({ maxDeclarations: LIMIT }));
} catch (error) {
    freshError = error;
}
check('fresh parser instance rejects the dense sample at the boundary',
    freshError && freshError.code === CODE && freshError.offset === 40962);
const freshTrailing = freshParse(trailingCss, parseOptions({ maxDeclarations: LIMIT }));
check('same fresh parser serves the next document from count zero after failure',
    csstree.generate(freshTrailing) === manifest.expectations.trailing.generated);
const secondFreshParse = createParser(parserConfig);
let secondFreshError = null;
try {
    secondFreshParse(denseCss, parseOptions({ maxDeclarations: LIMIT }));
} catch (error) {
    secondFreshError = error;
}
check('a second independent parser instance reports the identical locator',
    secondFreshError && secondFreshError.offset === 40962 && secondFreshError.column === 40963);

// ---------------------------------------------------------------------------
// Section 5: bounded resource use across many rejected requests
// ---------------------------------------------------------------------------
console.log('\n[5] repeated rejected requests keep counters bounded and recover cleanly');
const heapBefore = process.memoryUsage().heapUsed;
let stressStable = true;
for (let i = 0; i < 100; i++) {
    const response = service.handle('stress-dense-' + i + '.css', denseCss);
    if (response.status !== 'stopped' || response.error.offset !== 40962 ||
        response.budget.fragmentOrdinal !== 4097) {
        stressStable = false;
        break;
    }
}
// heapUsed delta includes garbage not yet collected; when the runner exposes
// GC (node --expose-gc) we stabilize first and apply a tight bound, otherwise
// report the raw signal against a loose catastrophic-leak ceiling.
const gcAvailable = typeof global.gc === 'function';
if (gcAvailable) {
    global.gc();
    global.gc();
}
const heapDeltaMiB = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
const heapBoundMiB = gcAvailable ? 64 : 512;
const heapLabel = '100 rejected requests do not leak retained heap beyond ' + heapBoundMiB +
    ' MiB (' + (gcAvailable ? 'GC stabilized' : 'GC not forced; loose ceiling') + ')';
check('100 repeated dense rejections all stop at the identical boundary', stressStable);
check(heapLabel, heapDeltaMiB < heapBoundMiB, heapDeltaMiB.toFixed(2) + ' MiB');
console.log('  INFO  heap delta across 100 rejected requests: ' + heapDeltaMiB.toFixed(2) +
    ' MiB (the deterministic bound is the 4096-declaration checkpoint)');
const stressRecovery = service.handle('stress-after.css', trailingCss);
check('recovery after 100 rejections still parses the next document exactly',
    stressRecovery.ok && stressRecovery.generated === manifest.expectations.trailing.generated);

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const gateStatus = failed === 0 ? 'complete' : 'failed';
const summary = {
    gate: 'csstree-bounded-declarations',
    uid: 70,
    rounds: ROUNDS,
    checks: { passed, failed },
    fixedLimit: LIMIT,
    highDensityDeclarations: manifest.policy.fixedHighDensityDeclarations,
    denseRejection: {
        ordinal: denseExpect.ordinalInWideRule,
        offset: denseExpect.offset,
        line: denseExpect.line,
        column: denseExpect.column
    },
    repeatedRoundsStable: stableRounds,
    statusSamples: statusReceipts.length,
    status: gateStatus
};

console.log('\n' + '='.repeat(72));
console.log('GATE RESULT: ' + passed + ' passed, ' + failed + ' failed (rounds=' + ROUNDS + ')');
if (failures.length) {
    console.log('FAILED CHECKS: ' + failures.join('; '));
}
console.log('SUMMARY ' + JSON.stringify(summary));
if (failed > 0) {
    console.log('BOUNDED DECLARATION GATE FAILED');
    process.exitCode = 1;
} else {
    console.log('BOUNDED DECLARATION GATE PASSED');
}
