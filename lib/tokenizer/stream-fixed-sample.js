// The single fixed sample and the independent lexer table for the UID-66
// acceptance gate ("streaming tokenizer, arbitrary split state machine").
//
// The sample is the ONLY input used by the repeated verification. It is built
// from exactly the construct set named in the task:
//   - a legal, closed block comment (plus a second trailing comment);
//   - a well-formed string that is cut across segments by the chunk plans and
//     by the exhaustive cut matrix ("cross-segment string");
//   - a valid escaped quote inside another string (contrast with the error);
//   - a valid URL;
//   - an erroneous escape inside an unquoted URL: `url(assets/bad\` + LF +
//     `x.png)` — a backslash immediately followed by a newline is not a valid
//     escape, so the scanner isolates a <bad-url-token> and recovers at the
//     closing `)`; the first-error offset is anchored below;
//   - independent rules after the bad token (`after: ok;`, the `.next` rule
//     and the trailing comment) which must keep their own boundaries.
//
// Offsets are UTF-16 code units, the same basis `tokenize` uses (strings are
// indexed with charCodeAt). `EXPECTED_TOKEN_TABLE` is a hand-anchored table of
// `[tokenName, start, end]` rows; the verifier cross-checks it against (a) the
// pinned whole-input `tokenize` and (b) a separately written spec lexer, and
// then requires every chunked run to reproduce it exactly.

export const FIXED_SAMPLE_ID = 'uid66-tokenizer-stream-per-token-isolation';

// Lines are joined with '\n' so the malformed escape deliberately contains a
// real line feed between `bad\` and `x.png` without relying on template
// literal line continuation semantics.
export const FIXED_SAMPLE_LINES = [
    '/* fixed-sample: legal comment */',
    '.box {',
    '  title: "cross-segment string";',
    '  safe: "escaped \\"quote\\" end";',
    '  icon: url(assets/logo.png);',
    '  broken: url(assets/bad\\',
    'x.png);',
    '  after: ok;',
    '}',
    '.next { width: 42px; color: red; }',
    '/* trailing comment */'
];

export const FIXED_SAMPLE = FIXED_SAMPLE_LINES.join('\n');

// Hand-anchored locators for the single deterministic parse error.
//   147 .. 169  the <bad-url-token> `url(assets/bad\<LF>x.png)`
//   161         the backslash introducing the malformed escape (first error)
//   162         the LF that makes `\` + newline an invalid escape
//   168         the recovery `)` (exclusive end is 169)
export const EXPECTED_FIRST_ERROR = Object.freeze({
    code: 'bad-url-invalid-escape',
    offset: 161,
    invalidatingOffset: 162,
    tokenStart: 147,
    tokenEnd: 169,
    type: 8, // TYPE.BadUrl
    name: 'bad-url-token'
});

export const EXPECTED_ERRORS = Object.freeze([
    Object.freeze({
        code: EXPECTED_FIRST_ERROR.code,
        offset: EXPECTED_FIRST_ERROR.offset,
        tokenStart: EXPECTED_FIRST_ERROR.tokenStart,
        tokenEnd: EXPECTED_FIRST_ERROR.tokenEnd,
        type: EXPECTED_FIRST_ERROR.type,
        name: EXPECTED_FIRST_ERROR.name
    })
]);

// Independent expected lexer table (56 rows), in document order.
export const EXPECTED_TOKEN_TABLE = Object.freeze([
    ['comment-token', 0, 33],
    ['whitespace-token', 33, 34],
    ['delim-token', 34, 35],
    ['ident-token', 35, 38],
    ['whitespace-token', 38, 39],
    ['{-token', 39, 40],
    ['whitespace-token', 40, 43],
    ['ident-token', 43, 48],
    ['colon-token', 48, 49],
    ['whitespace-token', 49, 50],
    ['string-token', 50, 72],
    ['semicolon-token', 72, 73],
    ['whitespace-token', 73, 76],
    ['ident-token', 76, 80],
    ['colon-token', 80, 81],
    ['whitespace-token', 81, 82],
    ['string-token', 82, 105],
    ['semicolon-token', 105, 106],
    ['whitespace-token', 106, 109],
    ['ident-token', 109, 113],
    ['colon-token', 113, 114],
    ['whitespace-token', 114, 115],
    ['url-token', 115, 135],
    ['semicolon-token', 135, 136],
    ['whitespace-token', 136, 139],
    ['ident-token', 139, 145],
    ['colon-token', 145, 146],
    ['whitespace-token', 146, 147],
    ['bad-url-token', 147, 169],
    ['semicolon-token', 169, 170],
    ['whitespace-token', 170, 173],
    ['ident-token', 173, 178],
    ['colon-token', 178, 179],
    ['whitespace-token', 179, 180],
    ['ident-token', 180, 182],
    ['semicolon-token', 182, 183],
    ['whitespace-token', 183, 184],
    ['}-token', 184, 185],
    ['whitespace-token', 185, 186],
    ['delim-token', 186, 187],
    ['ident-token', 187, 191],
    ['whitespace-token', 191, 192],
    ['{-token', 192, 193],
    ['whitespace-token', 193, 194],
    ['ident-token', 194, 199],
    ['colon-token', 199, 200],
    ['whitespace-token', 200, 201],
    ['dimension-token', 201, 205],
    ['semicolon-token', 205, 206],
    ['whitespace-token', 206, 207],
    ['ident-token', 207, 212],
    ['colon-token', 212, 213],
    ['whitespace-token', 213, 214],
    ['ident-token', 214, 217],
    ['semicolon-token', 217, 218],
    ['whitespace-token', 218, 219],
    ['}-token', 219, 220],
    ['whitespace-token', 220, 221],
    ['comment-token', 221, 243]
]);

// Hand-picked multi-segment cut positions. Each value is an offset at which a
// chunk ends; the next chunk starts there. The plan deliberately cuts inside
// every long-lived construct and exactly at the error introducer (161) and
// the invalidating newline (162).
export const NAMED_CUT_PLANS = Object.freeze({
    'critical-construct-boundaries': Object.freeze([
        12,   // inside the legal comment
        33,   // right after the legal comment
        50,   // right after the opening quote of the cross-segment string
        60,   // inside the cross-segment string
        71,   // just before its closing quote
        72,   // right after its closing quote
        82,   // opening quote of the escaped-quote string
        91,   // right after the first backslash of `\"`
        92,   // right after the escaped quote
        98,   // right after the second backslash
        105,  // end of the escaped-quote string
        115,  // start of the valid URL
        119,  // right after `url(`
        125,  // at the `/` inside the URL
        134,  // just before the URL closing `)`
        135,  // end of the valid URL
        147,  // start of the bad URL
        161,  // exactly after the malformed-escape backslash
        162,  // exactly after the invalidating LF
        163,  // inside the bad URL continuation
        168,  // just before the recovery `)`
        169,  // end of the bad URL
        186,  // before the `.next` rule
        191,  // after `next`
        192,  // after the whitespace
        193,  // after `{`
        205,  // after `42px`
        219,  // after the `.next` closing `}`
        221,  // after the final newline
        230   // inside the trailing comment
    ])
});

// Fixed chunk widths used by the size-sweep strategy (last chunk is shorter).
export const CHUNK_SIZE_SWEEPS = Object.freeze([1, 2, 3, 4, 5, 8, 13, 16, 32, 64]);

// Ordinary complete styles used by compatibility / no-residue interleaving.
// None of them shares state with the fixed sample: every run builds a fresh
// StreamingTokenizer (and the production `tokenize` is stateless as well).
export const ORDINARY_SAMPLES = Object.freeze([
    'body { margin: 0; padding: 0; }',
    '.a, .b > .c[attr="x"]:hover { color: #000; background: url(/i.png) no-repeat; }',
    '@media (max-width: 600px) { .card { display: flex; gap: 12px; } }',
    'a { content: "hello"; } b { color: red !important; }',
    '/* closed banner */ .x { width: 1px; color: red; }'
]);

// Truncated lexical fragments used by the lifecycle/residue checks. At end()
// each must reproduce the pinned whole-input table; when fed cut-by-cut they
// must never publish a half token.
export const TRUNCATED_FRAGMENTS = Object.freeze([
    '/* unterminated comment',
    '/* closed */ /* still open',
    '"unterminated string',
    '"trailing backslash\\',
    'url(foo',
    'url(foo\\',
    'url(foo\\\nbar)',
    '.foo\\',
    '\\33 ',
    '12.34e'
]);

export const VERIFY_ROUNDS = 6;

// Machine-readable status vocabulary used by the verifier and its receipts.
export const GATE_STATUS = Object.freeze({
    COMPLETE: 'COMPLETE', // full table reproduced (all tokens/errors accounted)
    STOPPED: 'STOPPED',   // an expected locatable error/recovery boundary was hit
    FAILED: 'FAILED'      // a contract invariant was violated
});
