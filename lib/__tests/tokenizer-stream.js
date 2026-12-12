import assert from 'assert';
import { StreamingTokenizer, tokenize, tokenNames, TokenStream } from 'css-tree';
import { runStreamGate } from '../tokenizer/stream-verify.js';
import { independentLex } from '../tokenizer/stream-independent-lexer.js';
import {
    FIXED_SAMPLE,
    EXPECTED_TOKEN_TABLE,
    EXPECTED_ERRORS,
    EXPECTED_FIRST_ERROR,
    NAMED_CUT_PLANS,
    CHUNK_SIZE_SWEEPS,
    ORDINARY_SAMPLES,
    TRUNCATED_FRAGMENTS
} from '../tokenizer/stream-fixed-sample.js';

const toRows = tokens => tokens.map(token => [token.name, token.start, token.end]);

function baselineTable(source) {
    const rows = [];
    tokenize(source, (type, start, end) => rows.push([tokenNames[type], start, end]));
    return rows;
}

function chunksFromCuts(source, cuts) {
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

function mulberry32(seed) {
    return function random() {
        let t = seed += 0x6D2B79F5;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function randomCuts(length, random) {
    const available = Math.max(1, length - 1);
    const count = Math.min(available, 1 + Math.floor(random() * 10));
    const cuts = new Set();
    let guard = 0;

    while (cuts.size < count && guard < count * 64 + 16) {
        cuts.add(1 + Math.floor(random() * (length - 1)));
        guard++;
    }

    return Array.from(cuts).sort((a, b) => a - b);
}

// Drive chunks through a fresh stream and, after every segment, verify that
// the published tokens are an exact prefix of the expected final table: a
// truncated construct must never publish a provisional/half token.
function runWithPrefixGuard(chunks) {
    const stream = new StreamingTokenizer();
    const prefixViolations = [];
    let feed = 0;

    for (const chunk of chunks) {
        stream.feed(chunk);
        feed++;

        for (let i = 0; i < stream.tokens.length; i++) {
            const token = stream.tokens[i];
            const expected = EXPECTED_TOKEN_TABLE[i];

            if (expected === undefined ||
                token.name !== expected[0] ||
                token.start !== expected[1] ||
                token.end !== expected[2]) {
                prefixViolations.push({
                    feed,
                    tokenIndex: i,
                    got: [token.name, token.start, token.end],
                    expected: expected || null
                });
            }
        }
    }

    stream.end();
    return { stream, prefixViolations };
}

describe('streaming tokenizer: per-token error isolation (UID-66)', () => {
    it('the hand-anchored table matches the independent spec lexer and the pinned tokenize', () => {
        const oracle = independentLex(FIXED_SAMPLE);

        assert.deepStrictEqual(oracle.tokens, EXPECTED_TOKEN_TABLE);
        assert.deepStrictEqual(
            oracle.errors.map(({ code, offset, tokenStart, tokenEnd }) => ({ code, offset, tokenStart, tokenEnd })),
            EXPECTED_ERRORS.map(({ code, offset, tokenStart, tokenEnd }) => ({ code, offset, tokenStart, tokenEnd }))
        );
        assert.deepStrictEqual(baselineTable(FIXED_SAMPLE), EXPECTED_TOKEN_TABLE);
    });

    it('reproduces the table for the named critical cut plan with prefix isolation', () => {
        const cuts = NAMED_CUT_PLANS['critical-construct-boundaries'];
        const { stream, prefixViolations } = runWithPrefixGuard(chunksFromCuts(FIXED_SAMPLE, cuts));

        assert.deepStrictEqual(prefixViolations, []);
        assert.deepStrictEqual(toRows(stream.tokens), EXPECTED_TOKEN_TABLE);
        assert.strictEqual(stream.tokens.length, EXPECTED_TOKEN_TABLE.length);

        for (const token of stream.tokens) {
            assert.strictEqual(token.text, FIXED_SAMPLE.slice(token.start, token.end));
        }
    });

    it('reproduces the table for every single cut position (arbitrary truncation)', () => {
        for (let cut = 1; cut < FIXED_SAMPLE.length; cut++) {
            const chunks = [FIXED_SAMPLE.slice(0, cut), FIXED_SAMPLE.slice(cut)];
            const { stream, prefixViolations } = runWithPrefixGuard(chunks);

            assert.deepStrictEqual(prefixViolations, [], `prefix violation at cut ${cut}`);
            assert.deepStrictEqual(toRows(stream.tokens), EXPECTED_TOKEN_TABLE, `table mismatch at cut ${cut}`);
        }
    });

    it('reproduces the table for every fixed chunk-size sweep', () => {
        for (const size of CHUNK_SIZE_SWEEPS) {
            const { stream, prefixViolations } = runWithPrefixGuard(sizeChunks(FIXED_SAMPLE, size));

            assert.deepStrictEqual(prefixViolations, [], `prefix violation at size ${size}`);
            assert.deepStrictEqual(toRows(stream.tokens), EXPECTED_TOKEN_TABLE, `table mismatch at size ${size}`);
        }
    });

    it('reproduces the table for deterministic random multi-cut plans', () => {
        const random = mulberry32(0xC57EED);

        for (let plan = 0; plan < 60; plan++) {
            const cuts = randomCuts(FIXED_SAMPLE.length, random);
            const { stream, prefixViolations } = runWithPrefixGuard(chunksFromCuts(FIXED_SAMPLE, cuts));

            assert.deepStrictEqual(prefixViolations, [], `prefix violation at plan ${plan} cuts ${JSON.stringify(cuts)}`);
            assert.deepStrictEqual(toRows(stream.tokens), EXPECTED_TOKEN_TABLE, `table mismatch at plan ${plan}`);
        }
    });

    it('preserves the first-error offset and recovers to the next independent rule', () => {
        const cuts = NAMED_CUT_PLANS['critical-construct-boundaries'];
        const { stream } = runWithPrefixGuard(chunksFromCuts(FIXED_SAMPLE, cuts));

        assert.deepStrictEqual(
            stream.errors.map(({ code, offset, tokenStart, tokenEnd, type, name }) =>
                ({ code, offset, tokenStart, tokenEnd, type, name })),
            EXPECTED_ERRORS
        );
        assert.strictEqual(stream.firstError.offset, EXPECTED_FIRST_ERROR.offset);
        assert.strictEqual(stream.firstError.code, 'bad-url-invalid-escape');
        assert.strictEqual(stream.firstError.tokenStart, 147);
        assert.strictEqual(stream.firstError.tokenEnd, 169);

        const badIndex = stream.firstError.tokenIndex;
        assert.strictEqual(stream.tokens[badIndex].name, 'bad-url-token');
        assert.deepStrictEqual(
            [stream.tokens[badIndex + 1].name, stream.tokens[badIndex + 1].start, stream.tokens[badIndex + 1].end],
            ['semicolon-token', 169, 170]
        );
    });

    it('does not split maximal-munch constructs truncated at the frontier (regressions)', () => {
        // These cases exposed provisional publication in an earlier checkpoint
        // design; each must equal whole-input tokenization under char cuts.
        const regressions = [
            '12.', '12.3', '12.34e', '12.34e+', '12.34e+5',
            'x\\61  ', 'x\\61', '#a\\61', '@b\\61',
            'url(foo\\', 'url(foo\\\nbar)', '"abc\\', '/* unterminated', 'a\\'
        ];

        for (const source of regressions) {
            const expected = baselineTable(source);

            for (const size of [1, 2, 3]) {
                const stream = new StreamingTokenizer();
                for (const chunk of sizeChunks(source, size)) {
                    stream.feed(chunk);
                }
                stream.end();

                assert.deepStrictEqual(toRows(stream.tokens), expected,
                    `regression mismatch for ${JSON.stringify(source)} size ${size}`);
            }
        }
    });

    it('is deterministic across repeated runs and interleaved requests with fresh instances', () => {
        const cuts = NAMED_CUT_PLANS['critical-construct-boundaries'];
        const fingerprint = JSON.stringify(EXPECTED_TOKEN_TABLE);

        for (let round = 0; round < 20; round++) {
            const fixed = new StreamingTokenizer();
            for (const chunk of chunksFromCuts(FIXED_SAMPLE, cuts)) {
                fixed.feed(chunk);
            }
            fixed.end();
            assert.strictEqual(JSON.stringify(toRows(fixed.tokens)), fingerprint);

            for (const source of [...ORDINARY_SAMPLES, ...TRUNCATED_FRAGMENTS]) {
                const expected = baselineTable(source);
                const interleaved = new StreamingTokenizer();
                for (const chunk of sizeChunks(source, 3)) {
                    interleaved.feed(chunk);
                }
                interleaved.end();
                assert.deepStrictEqual(toRows(interleaved.tokens), expected, `residue/interleave for ${JSON.stringify(source)}`);
            }
        }
    });

    it('enforces the stream state lifecycle and tolerates empty/Binary input', () => {
        const stream = new StreamingTokenizer();
        stream.feed('.a');
        stream.end();

        assert.strictEqual(stream.state, 'finished');
        assert.throws(() => stream.feed('b'), /already ended/);
        assert.doesNotThrow(() => {
            stream.end();
            stream.end();
        });

        const empty = new StreamingTokenizer();
        empty.end();
        assert.strictEqual(empty.tokens.length, 0);
        assert.strictEqual(empty.firstError, null);

        // UTF-8 multibyte character split across binary chunks.
        const bytes = new TextEncoder().encode('/* héllo */');
        const lead = bytes.indexOf(0xC3);
        const binary = new StreamingTokenizer();
        binary.feed(bytes.slice(0, lead + 1));
        binary.feed(bytes.slice(lead + 1, lead + 2));
        binary.feed(bytes.slice(lead + 2));
        binary.end();
        assert.deepStrictEqual(toRows(binary.tokens), baselineTable('/* héllo */'));
    });

    it('keeps the legacy tokenize entry and TokenStream dump compatible', () => {
        const legacy = [];
        tokenize(FIXED_SAMPLE, (type, start, end) => legacy.push({ type, start, end }));
        assert.strictEqual(legacy.length, EXPECTED_TOKEN_TABLE.length);
        legacy.forEach((row, i) => {
            assert.strictEqual(tokenNames[row.type], EXPECTED_TOKEN_TABLE[i][0]);
            assert.strictEqual(row.start, EXPECTED_TOKEN_TABLE[i][1]);
            assert.strictEqual(row.end, EXPECTED_TOKEN_TABLE[i][2]);
        });

        const dump = new TokenStream(FIXED_SAMPLE, tokenize).dump();
        assert.strictEqual(dump.length, EXPECTED_TOKEN_TABLE.length);
        dump.forEach((token, i) => {
            assert.strictEqual(token.type, EXPECTED_TOKEN_TABLE[i][0]);
            assert.strictEqual(token.chunk, FIXED_SAMPLE.slice(EXPECTED_TOKEN_TABLE[i][1], EXPECTED_TOKEN_TABLE[i][2]));
        });

        // The main package entry exposes the same class used by the tests.
        assert.strictEqual(StreamingTokenizer.name, 'StreamingTokenizer');
    });

    it('passes the reusable acceptance gate engine (matrix + fuzz + lifecycle)', async () => {
        const { summary } = await runStreamGate({ rounds: 1, verbose: false });
        assert.strictEqual(summary.failures, 0, JSON.stringify(summary.failedGroups, null, 2));
        assert.strictEqual(summary.status, 'COMPLETE');
        assert.ok(summary.plansRun >= 250);
    });
});
