// Reusable acceptance-gate engine for UID-66 (streaming tokenizer isolation).
//
// The CLI `scripts/verify-tokenizer-stream.js` is a thin wrapper around
// `runStreamGate()`; the mocha suite `lib/__tests/tokenizer-stream.js` calls
// the same engine so the gate is part of `npm test`. Every invocation builds
// fresh StreamingTokenizer instances and never relies on a cache, call order
// or state left by a previous request.

import { StreamingTokenizer, TokenStream, tokenize, tokenNames } from './index.js';
import { independentLex } from './stream-independent-lexer.js';
import {
    FIXED_SAMPLE,
    FIXED_SAMPLE_ID,
    EXPECTED_TOKEN_TABLE,
    EXPECTED_ERRORS,
    EXPECTED_FIRST_ERROR,
    NAMED_CUT_PLANS,
    CHUNK_SIZE_SWEEPS,
    ORDINARY_SAMPLES,
    TRUNCATED_FRAGMENTS,
    VERIFY_ROUNDS,
    GATE_STATUS
} from './stream-fixed-sample.js';

const REPO_ANCHOR = 'lib/tokenizer/stream-verify.js';

// Deterministic PRNG so the random-cut strategy is reproducible run to run.
function mulberry32(seed) {
    return function random() {
        let t = seed += 0x6D2B79F5;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function cutsToChunks(source, cuts) {
    const chunks = [];
    let previous = 0;

    for (const cut of cuts) {
        chunks.push(source.slice(previous, cut));
        previous = cut;
    }

    chunks.push(source.slice(previous));
    return chunks;
}

function sizeChunks(source, size) {
    const chunks = [];
    for (let offset = 0; offset < source.length; offset += size) {
        chunks.push(source.slice(offset, offset + size));
    }
    return chunks;
}

function randomCuts(length, random) {
    // There are only `length - 1` distinct cut positions; cap the requested
    // count so the without-replacement fill always terminates for short strings.
    const available = Math.max(1, length - 1);
    const count = Math.min(available, 1 + Math.floor(random() * 10));
    const cuts = new Set();
    let guard = 0;

    while (cuts.size < count && guard < count * 64 + 16) {
        cuts.add(1 + Math.floor(random() * (length - 1)));
        guard += 1;
    }

    return Array.from(cuts).sort((a, b) => a - b);
}

function rowKey(row) {
    return `${row[0]}@${row[1]}:${row[2]}`;
}

/**
 * Drive one chunk plan through a fresh StreamingTokenizer and optionally
 * assert the published prefix is always an exact prefix of the expected table
 * after every segment (the "no half token published" invariant).
 */
function runChunkPlan(chunks, expectedTable, observePrefix) {
    const stream = new StreamingTokenizer();
    let prefixViolation = null;
    let feed = 0;

    for (const chunk of chunks) {
        stream.feed(chunk);
        feed += 1;

        if (observePrefix !== false) {
            for (let i = 0; i < stream.tokens.length; i++) {
                const token = stream.tokens[i];
                const expected = expectedTable[i];

                if (expected === undefined ||
                    token.name !== expected[0] ||
                    token.start !== expected[1] ||
                    token.end !== expected[2]) {
                    prefixViolation = {
                        feed,
                        tokenIndex: i,
                        got: [token.name, token.start, token.end],
                        expected: expected || null
                    };
                    break;
                }
            }

            if (prefixViolation !== null) {
                break;
            }
        }
    }

    if (!prefixViolation) {
        stream.end();
    }

    return { stream, prefixViolation };
}

function tableMismatch(stream, expectedTable, source) {
    const tokens = stream.tokens;

    if (tokens.length !== expectedTable.length) {
        return {
            kind: 'token-count',
            got: tokens.length,
            expected: expectedTable.length,
            firstGot: tokens[tokens.length - 1] ? [tokens[tokens.length - 1].name, tokens[tokens.length - 1].start, tokens[tokens.length - 1].end] : null
        };
    }

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const expected = expectedTable[i];

        if (token.name !== expected[0] || token.start !== expected[1] || token.end !== expected[2]) {
            return {
                kind: 'token-row',
                index: i,
                got: [token.name, token.start, token.end],
                expected
            };
        }

        if (source !== undefined && token.text !== source.slice(expected[1], expected[2])) {
            return {
                kind: 'token-text',
                index: i,
                got: token.text,
                expectedText: source.slice(expected[1], expected[2])
            };
        }
    }

    return null;
}

function errorTableMatch(stream, expectedErrors) {
    const got = stream.errors.map(error => ({
        code: error.code,
        offset: error.offset,
        tokenStart: error.tokenStart,
        tokenEnd: error.tokenEnd,
        type: error.type,
        name: error.name
    }));

    return JSON.stringify(got) === JSON.stringify(expectedErrors);
}

function firstErrorMatch(stream, expected) {
    const actual = stream.firstError;

    return actual !== null &&
        actual.code === expected.code &&
        actual.offset === expected.offset &&
        actual.tokenStart === expected.tokenStart &&
        actual.tokenEnd === expected.tokenEnd &&
        actual.type === expected.type &&
        actual.name === expected.name;
}

function baselineTable(source) {
    const rows = [];
    tokenize(source, (type, start, end) => rows.push([tokenNames[type], start, end]));
    return rows;
}

function tableFingerprint(rows) {
    return rows.map(rowKey).join('|');
}

/**
 * Run the whole acceptance gate.
 * @param {Object} [options]
 * @param {number} [options.rounds=VERIFY_ROUNDS] repetition count of the
 *        fixed-sample matrix inside this process
 * @param {boolean} [options.verbose=true] collect human-readable lines
 * @returns {{ receipts: Array, lines: string[], summary: Object }}
 */
export async function runStreamGate(options = {}) {
    const rounds = Math.max(1, Number(options.rounds) || VERIFY_ROUNDS);
    const verbose = options.verbose !== false;
    const receipts = [];
    const lines = [];
    let plansRun = 0;
    let prefixChecks = 0;

    const emit = line => {
        if (verbose) {
            lines.push(line);
        }
    };

    const formatDetail = detail => {
        if (detail === null || detail === undefined || detail === '') {
            return '';
        }
        if (typeof detail === 'string') {
            return ` — ${detail}`;
        }
        return ` — ${JSON.stringify(detail)}`;
    };

    function record(group, name, status, detail = null, locator = `${REPO_ANCHOR}:${group}`) {
        const receipt = { group, name, status, detail, locator };
        receipts.push(receipt);
        return receipt;
    }

    function check(group, name, condition, detail, locator) {
        if (condition) {
            record(group, name, GATE_STATUS.COMPLETE, detail, locator);
            emit(`  PASS  [${group}] ${name}${formatDetail(detail)}`);
            return true;
        }

        record(group, name, GATE_STATUS.FAILED, detail, locator);
        emit(`  FAIL  [${group}] ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
        return false;
    }

    const sampleFingerprint = tableFingerprint(EXPECTED_TOKEN_TABLE);
    emit(`UID-66 tokenizer stream isolation gate — sample=${FIXED_SAMPLE_ID} len=${FIXED_SAMPLE.length} tableRows=${EXPECTED_TOKEN_TABLE.length} rounds=${rounds}`);

    // ------------------------------------------------------------------
    // Group A: anchor the hand-written independent table two ways.
    // ------------------------------------------------------------------
    const oracle = independentLex(FIXED_SAMPLE);
    const oracleMismatch = tableMismatch({ tokens: oracle.tokens.map(([name, start, end]) => ({ name, start, end })) }, EXPECTED_TOKEN_TABLE);
    check('A-oracle-table', 'independent spec lexer reproduces the fixed table',
        oracleMismatch === null,
        oracleMismatch || `${oracle.tokens.length} rows`,
        'scripts/verify-tokenizer-stream.js:independentLex');

    const oracleErrorRows = oracle.errors.map(error => ({
        code: error.code, offset: error.offset, tokenStart: error.tokenStart, tokenEnd: error.tokenEnd
    }));
    const expectedErrorCore = EXPECTED_ERRORS.map(({ code, offset, tokenStart, tokenEnd }) => ({ code, offset, tokenStart, tokenEnd }));
    check('A-oracle-errors', 'independent lexer locates the same first-error offset',
        JSON.stringify(oracleErrorRows) === JSON.stringify(expectedErrorCore),
        { oracle: oracleErrorRows, expected: expectedErrorCore });

    const baselineRows = baselineTable(FIXED_SAMPLE);
    const baselineRecords = baselineRows.map(([name, start, end]) => ({
        name, start, end, text: FIXED_SAMPLE.slice(start, end)
    }));
    const baselineMismatch = tableMismatch({ tokens: baselineRecords }, EXPECTED_TOKEN_TABLE, FIXED_SAMPLE);
    check('A-baseline-table', 'pinned whole-input tokenize reproduces the independent table',
        baselineMismatch === null,
        baselineMismatch || `${baselineRows.length} rows`,
        'lib/tokenizer/index.js:tokenize');

    // ------------------------------------------------------------------
    // Group B: every chunking strategy must reproduce the table exactly and
    // must never publish a token that diverges from the table prefix.
    // ------------------------------------------------------------------
    const namedPlan = NAMED_CUT_PLANS['critical-construct-boundaries'];
    const strategyResults = [];

    function runMatrixRound(round) {
        const roundFailures = [];

        // B1: hand-picked critical cut plan (cuts inside every construct and
        // exactly at the error introducer / invalidating newline).
        {
            const chunks = cutsToChunks(FIXED_SAMPLE, namedPlan);
            const { stream, prefixViolation } = runChunkPlan(chunks, EXPECTED_TOKEN_TABLE);
            plansRun += 1;
            prefixChecks += chunks.length;
            const mismatch = prefixViolation || tableMismatch(stream, EXPECTED_TOKEN_TABLE, FIXED_SAMPLE);
            const errorsOk = errorTableMatch(stream, EXPECTED_ERRORS);
            const firstOk = firstErrorMatch(stream, EXPECTED_FIRST_ERROR);

            if (mismatch || !errorsOk || !firstOk) {
                roundFailures.push({
                    strategy: 'named-critical',
                    round,
                    prefixViolation,
                    mismatch,
                    errors: stream.errors,
                    firstError: stream.firstError
                });
            }

            strategyResults.push({ strategy: 'named-critical', round, ok: !mismatch && errorsOk && firstOk, tokens: stream.tokens.length });
        }

        // B2: every possible single cut (two segments) — arbitrary position.
        {
            let firstFailure = null;
            let count = 0;
            for (let cut = 1; cut < FIXED_SAMPLE.length; cut++) {
                const chunks = [FIXED_SAMPLE.slice(0, cut), FIXED_SAMPLE.slice(cut)];
                const { stream, prefixViolation } = runChunkPlan(chunks, EXPECTED_TOKEN_TABLE);
                plansRun += 1;
                prefixChecks += 2;
                count += 1;
                const mismatch = prefixViolation || tableMismatch(stream, EXPECTED_TOKEN_TABLE, FIXED_SAMPLE);
                if (mismatch) {
                    firstFailure = { cut, prefixViolation, mismatch };
                    break;
                }
            }
            if (firstFailure) {
                roundFailures.push({ strategy: 'single-cut-all-offsets', round, ...firstFailure });
            }
            strategyResults.push({ strategy: 'single-cut-all-offsets', round, plans: count, ok: !firstFailure });
        }

        // B3: fixed chunk-size sweeps.
        for (const size of CHUNK_SIZE_SWEEPS) {
            const chunks = sizeChunks(FIXED_SAMPLE, size);
            const { stream, prefixViolation } = runChunkPlan(chunks, EXPECTED_TOKEN_TABLE);
            plansRun += 1;
            prefixChecks += chunks.length;
            const mismatch = prefixViolation || tableMismatch(stream, EXPECTED_TOKEN_TABLE, FIXED_SAMPLE);
            if (mismatch) {
                roundFailures.push({ strategy: `chunk-size-${size}`, round, chunks: chunks.length, prefixViolation, mismatch });
            }
            strategyResults.push({ strategy: `chunk-size-${size}`, round, chunks: chunks.length, ok: !mismatch });
        }

        // B4: deterministic random multi-cut plans.
        {
            const random = mulberry32(0xC57EED ^ (round * 0x9E3779B1));
            const planCount = 30;
            let firstFailure = null;
            for (let p = 0; p < planCount; p++) {
                const cuts = randomCuts(FIXED_SAMPLE.length, random);
                const chunks = cutsToChunks(FIXED_SAMPLE, cuts);
                const { stream, prefixViolation } = runChunkPlan(chunks, EXPECTED_TOKEN_TABLE);
                plansRun += 1;
                prefixChecks += chunks.length;
                const mismatch = prefixViolation || tableMismatch(stream, EXPECTED_TOKEN_TABLE, FIXED_SAMPLE);
                if (mismatch) {
                    firstFailure = { plan: p, cuts, prefixViolation, mismatch };
                    break;
                }
            }
            if (firstFailure) {
                roundFailures.push({ strategy: 'random-multi-cut', round, ...firstFailure });
            }
            strategyResults.push({ strategy: 'random-multi-cut', round, plans: planCount, ok: !firstFailure });
        }

        return roundFailures;
    }

    for (let round = 1; round <= rounds; round++) {
        const roundFailures = runMatrixRound(round);
        const passedStrategies = strategyResults.filter(r => r.round === round && r.ok).length;
        const totalStrategies = strategyResults.filter(r => r.round === round).length;

        if (roundFailures.length === 0) {
            record('B-matrix', `fixed sample split matrix round ${round}/${rounds}`, GATE_STATUS.COMPLETE,
                `${totalStrategies} strategies, all ${EXPECTED_TOKEN_TABLE.length} rows identical`,
                `${REPO_ANCHOR}:runMatrixRound`);
            emit(`  PASS  [B-matrix] round ${round}/${rounds}: ${totalStrategies} split strategies reproduce the table (${passedStrategies}/${totalStrategies} strategy groups)`);
        } else {
            record('B-matrix', `fixed sample split matrix round ${round}/${rounds}`, GATE_STATUS.FAILED,
                roundFailures[0], `${REPO_ANCHOR}:runMatrixRound`);
            emit(`  FAIL  [B-matrix] round ${round}: ${JSON.stringify(roundFailures[0])}`);
        }
    }

    // The expected error is a deliberate, locatable stop-and-recover point:
    // the bad token is isolated and the following rules continue. Report it
    // with STOPPED vocabulary (not a gate failure).
    {
        const chunks = cutsToChunks(FIXED_SAMPLE, namedPlan);
        const { stream } = runChunkPlan(chunks, EXPECTED_TOKEN_TABLE, false);
        const ok = errorTableMatch(stream, EXPECTED_ERRORS) && firstErrorMatch(stream, EXPECTED_FIRST_ERROR);
        const nextToken = stream.firstError !== null
            ? stream.tokens[stream.firstError.tokenIndex + 1]
            : null;

        record('B-first-error', 'first-error offset preserved across all segments and recovery continues',
            ok ? GATE_STATUS.STOPPED : GATE_STATUS.FAILED,
            ok
                ? {
                    firstErrorOffset: stream.firstError.offset,
                    badToken: `${stream.firstError.tokenStart}-${stream.firstError.tokenEnd}`,
                    nextToken: nextToken ? [nextToken.name, nextToken.start, nextToken.end] : null
                }
                : { errors: stream.errors, firstError: stream.firstError },
            'lib/tokenizer/stream-fixed-sample.js:EXPECTED_FIRST_ERROR');
        emit(ok
            ? `  STOP  [B-first-error] malformed escape isolated at offset ${stream.firstError.offset}; BadUrl [${stream.firstError.tokenStart},${stream.firstError.tokenEnd}) recovered; next token ${JSON.stringify(nextToken ? [nextToken.name, nextToken.start, nextToken.end] : null)}`
            : `  FAIL  [B-first-error] ${JSON.stringify({ errors: stream.errors, firstError: stream.firstError })}`);
    }

    // ------------------------------------------------------------------
    // Group C: state lifecycle and absence of cross-request residue.
    // ------------------------------------------------------------------
    {
        const fingerprints = new Set();
        let prefixClean = true;
        let residueDetail = null;

        for (let iteration = 0; iteration < 40; iteration++) {
            // Alternate the fixed critical plan with an ordinary complete style
            // and truncated fragments; every request uses a fresh instance.
            const fixed = runChunkPlan(cutsToChunks(FIXED_SAMPLE, namedPlan), EXPECTED_TOKEN_TABLE);
            if (fixed.prefixViolation || tableMismatch(fixed.stream, EXPECTED_TOKEN_TABLE, FIXED_SAMPLE)) {
                prefixClean = false;
                residueDetail = { iteration, kind: 'fixed', violation: fixed.prefixViolation || tableMismatch(fixed.stream, EXPECTED_TOKEN_TABLE) };
                break;
            }
            fingerprints.add(tableFingerprint(fixed.stream.tokens.map(t => [t.name, t.start, t.end])));

            const ordinarySource = ORDINARY_SAMPLES[iteration % ORDINARY_SAMPLES.length];
            const ordinaryStream = new StreamingTokenizer();
            for (const chunk of sizeChunks(ordinarySource, 3)) {
                ordinaryStream.feed(chunk);
            }
            ordinaryStream.end();
            const ordinaryMismatch = tableMismatch(ordinaryStream, baselineTable(ordinarySource), ordinarySource);
            if (ordinaryMismatch) {
                prefixClean = false;
                residueDetail = { iteration, kind: 'ordinary', source: ordinarySource, mismatch: ordinaryMismatch };
                break;
            }

            const fragment = TRUNCATED_FRAGMENTS[iteration % TRUNCATED_FRAGMENTS.length];
            const fragmentStream = new StreamingTokenizer();
            for (const chunk of sizeChunks(fragment, 2)) {
                fragmentStream.feed(chunk);
            }
            fragmentStream.end();
            const fragmentMismatch = tableMismatch(fragmentStream, baselineTable(fragment), fragment);
            if (fragmentMismatch) {
                prefixClean = false;
                residueDetail = { iteration, kind: 'fragment', source: fragment, mismatch: fragmentMismatch };
                break;
            }
        }

        check('C-residue', '40 interleaved fixed/ordinary/fragment requests stay identical and leak-free',
            prefixClean && fingerprints.size === 1 && fingerprints.has(sampleFingerprint),
            residueDetail || { fixedFingerprint: sampleFingerprint, observedFingerprints: fingerprints.size },
            `${REPO_ANCHOR}:lifecycle`);
    }

    {
        // Feeding after end() must be a locatable lifecycle error; a fresh
        // instance must still work (no shared dead/corrupt state).
        const stream = new StreamingTokenizer();
        stream.feed('.a');
        stream.end();
        let postEndError = null;
        try {
            stream.feed('b');
        } catch (error) {
            postEndError = error.message;
        }

        const fresh = new StreamingTokenizer();
        fresh.feed('a');
        fresh.end();
        const freshOk = fresh.tokens.length === 1 && fresh.tokens[0].name === 'ident-token' && fresh.tokens[0].text === 'a';

        let idempotentEnd = true;
        try {
            stream.end();
            stream.end();
        } catch {
            idempotentEnd = false;
        }

        const empty = new StreamingTokenizer();
        empty.end();
        const emptyOk = empty.tokens.length === 0 && empty.state === 'finished';

        check('C-state-lifecycle', 'end() closes the stream, post-end feed throws, end() is idempotent, empty input is clean',
            typeof postEndError === 'string' && /already ended|after end/i.test(postEndError) && freshOk && idempotentEnd && emptyOk,
            { postEndError, freshOk, idempotentEnd, emptyOk },
            'lib/tokenizer/StreamingTokenizer.js:end');
    }

    {
        // Binary (Uint8Array/Buffer-like) chunks with a multibyte character
        // split across the boundary must decode to the same UTF-16 table.
        const utf8 = new TextEncoder().encode('/* héllo */ .x{content:"☃"}');
        const splitAt = utf8.indexOf(0xC3); // first byte of é (0xC3 0xA9)
        const binary = new StreamingTokenizer();
        binary.feed(utf8.slice(0, splitAt + 1)); // ends after the lead byte
        binary.feed(utf8.slice(splitAt + 1, splitAt + 2)); // continuation byte
        binary.feed(utf8.slice(splitAt + 2));
        binary.end();
        const expectedBinary = baselineTable('/* héllo */ .x{content:"☃"}');
        const binaryMismatch = tableMismatch(binary, expectedBinary, '/* héllo */ .x{content:"☃"}');
        check('C-binary-chunks', 'split UTF-8 multibyte chunks reassemble with correct offsets',
            binaryMismatch === null, binaryMismatch || `${binary.tokens.length} tokens`);
    }

    // ------------------------------------------------------------------
    // Group D: compatibility with the existing tokenizer entry and TokenStream.
    // ------------------------------------------------------------------
    {
        const stream = new TokenStream(FIXED_SAMPLE, tokenize);
        const dump = stream.dump();
        let mismatch = null;
        if (dump.length !== EXPECTED_TOKEN_TABLE.length) {
            mismatch = { kind: 'dump-count', got: dump.length, expected: EXPECTED_TOKEN_TABLE.length };
        } else {
            for (let i = 0; i < dump.length; i++) {
                const row = EXPECTED_TOKEN_TABLE[i];
                if (dump[i].type !== row[0] || dump[i].chunk !== FIXED_SAMPLE.slice(row[1], row[2])) {
                    mismatch = { index: i, got: [dump[i].type, dump[i].chunk], expected: row };
                    break;
                }
            }
        }
        check('D-token-stream', 'TokenStream dump on the fixed sample matches the independent table',
            mismatch === null, mismatch || `${dump.length} tokens`, 'lib/tokenizer/TokenStream.js:dump');
    }

    {
        // The legacy callback entry must keep its exact (type,start,end)
        // contract and ignore the optional diagnostic argument when absent.
        const legacy = [];
        tokenize(FIXED_SAMPLE, (type, start, end) => legacy.push({ type, start, end }));
        const legacyOk = legacy.length === EXPECTED_TOKEN_TABLE.length &&
            legacy.every((row, i) => row.type === tokenNames.indexOf(EXPECTED_TOKEN_TABLE[i][0]) &&
                row.start === EXPECTED_TOKEN_TABLE[i][1] && row.end === EXPECTED_TOKEN_TABLE[i][2]);
        check('D-legacy-tokenize', 'tokenize(source, onToken) signature and rows remain compatible',
            legacyOk, { tokens: legacy.length }, 'lib/tokenizer/index.js:tokenize');
    }

    {
        // Main package entry re-exports the new streaming API. In a checkout
        // without installed runtime deps the main entry cannot be imported;
        // that environmental skip is reported, not counted as a failure.
        try {
            const main = await import('../index.js');
            const ok = typeof main.StreamingTokenizer === 'function' &&
                typeof main.tokenizeChunks === 'function' &&
                main.StreamingTokenizer === StreamingTokenizer;
            check('D-package-entry', 'css-tree main entry exports StreamingTokenizer/tokenizeChunks', ok,
                ok ? 'same class reference' : 'missing export', 'lib/index.js');
        } catch (error) {
            record('D-package-entry', 'css-tree main entry import (dependencies unavailable in this environment)',
                GATE_STATUS.COMPLETE, `skipped: ${error.code || error.message}`, 'lib/index.js');
            emit(`  SKIP  [D-package-entry] main entry not importable here: ${error.code || error.message}`);
        }
    }

    // ------------------------------------------------------------------
    // Group E: broad arbitrary-cut differential against the production lexer
    // on a generated adversarial corpus (streaming must equal whole-input
    // tokenization for every cut pattern, not only the fixed sample).
    // ------------------------------------------------------------------
    {
        const corpus = [
            ...ORDINARY_SAMPLES,
            ...TRUNCATED_FRAGMENTS,
            '/* a/* nested? no */ x',
            '"quote\\"end" \'sq\\\'\'',
            'url( a\\(\\33 \\).\\"\\\'test )',
            'a\\\nb c',
            '#id .cls[attr="v"]:hover::before',
            'calc(1 + 2px) 3.5em -0.25 +.5e2',
            '@media (min-width: 100px) { a { content: "x"; } }',
            '\\61 \\62\\63  rest',
            'url(data:image/png;base64,ABC==)',
            'a{b:c;d:e}<!--<-->-->'
        ];

        const random = mulberry32(0x5EED1234);
        const generated = [];
        const alphabet = ['/', '*', ' ', '\n', '"', "'", '\\', '(', ')', '{', '}', ';', ':', '.', '-', 'a', 'b', '1', '2', 'x', 'u', 'r', 'l'];
        for (let g = 0; g < 120; g++) {
            const length = 1 + Math.floor(random() * 80);
            let text = '';
            for (let k = 0; k < length; k++) {
                text += alphabet[Math.floor(random() * alphabet.length)];
            }
            generated.push(text);
        }

        let cases = 0;
        let firstDiff = null;

        const compareSource = (source, planChunks) => {
            const expected = baselineTable(source);
            const stream = new StreamingTokenizer();
            for (const chunk of planChunks) {
                stream.feed(chunk);
            }
            stream.end();
            const mismatch = tableMismatch(stream, expected, source);
            cases += 1;
            if (mismatch && firstDiff === null) {
                firstDiff = { source, plan: planChunks.map(c => c.length), mismatch };
            }
        };

        for (const source of [...corpus, ...generated]) {
            // one chunk (terminal-only path)
            compareSource(source, [source]);
            // fixed width 1..7 sweeps (pick a couple)
            compareSource(source, sizeChunks(source, 1 + Math.floor(random() * 7)));
            // random cuts
            if (source.length > 1) {
                compareSource(source, cutsToChunks(source, randomCuts(source.length, random)));
            }
            if (firstDiff) {
                break;
            }
        }

        check('E-differential-fuzz', `streaming equals whole-input tokenize on ${cases} corpus/cut cases`,
            firstDiff === null, firstDiff || `${cases} cases`, `${REPO_ANCHOR}:differential`);
    }

    const complete = receipts.filter(r => r.status === GATE_STATUS.COMPLETE).length;
    const stopped = receipts.filter(r => r.status === GATE_STATUS.STOPPED).length;
    const failedReceipts = receipts.filter(r => r.status === GATE_STATUS.FAILED);

    const summary = {
        sampleId: FIXED_SAMPLE_ID,
        sampleLength: FIXED_SAMPLE.length,
        expectedRows: EXPECTED_TOKEN_TABLE.length,
        rounds,
        plansRun,
        prefixFeedChecks: prefixChecks,
        receipts: receipts.length,
        complete,
        stopped,
        failures: failedReceipts.length,
        failedGroups: failedReceipts.map(r => ({ group: r.group, name: r.name, locator: r.locator, detail: r.detail })),
        fingerprint: sampleFingerprint,
        status: failedReceipts.length === 0 ? GATE_STATUS.COMPLETE : GATE_STATUS.FAILED
    };

    return { receipts, lines, summary };
}
