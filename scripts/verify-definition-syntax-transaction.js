// Transactional parsing verification for the definition syntax parser.
//
// The same fixed sample set is run repeatedly in fresh processes/scopes. The
// check never relies on a cache, call order or residue left by a previous
// request: every parse() call creates its own scanner, and every expectation
// is asserted from scratch. Exit code is the machine-readable status:
//   0 - all samples reached a complete, locatable status (success or failure)
//   1 - at least one sample violated the transactional guarantees
import { parse, generate } from '../lib/definition-syntax/index.js';
import { createLexer } from '../lib/index.js';

const FAIL_SAMPLES = [
    { source: 'foo(bar(baz | ) qux)', offset: 13, message: 'Unexpected combinator' },
    { source: 'a [ b c+ | ] d', offset: 10, message: 'Unexpected combinator' },
    { source: 'foo(a | [b * )', offset: 11, message: 'Expect `]`' },
    { source: 'a | | b', offset: 3, message: 'Unexpected combinator' },
    { source: 'foo(bar([ baz +))', offset: 14, message: 'Expect `]`' },
    { source: 'goo([ <x> || | ] y)+', offset: 12, message: 'Unexpected combinator' },
    { source: 'fn(a+, [ b# | ] c)', offset: 13, message: 'Unexpected combinator' },
    { source: '<x>{,2}', offset: 4, message: 'Expect a number' },
    { source: '[a', offset: 2, message: 'Expect `]`' },
    { source: '<a', offset: 2, message: 'Expect `>`' },
    { source: 'a&b', offset: 2, message: 'Expect `&`' },
    { source: '#', offset: 0, message: 'Unexpected input' }
];

const OK_SAMPLES = [
    'simple',
    'a | b | c',
    'foo( bar, baz? )',
    'foo(bar(baz) | qux)+',
    '[ a b | c && d || e ]#?',
    '<integer [0, 10]>+ | <length-percentage>',
    'a+# b{2,3}? c*',
    '<boolean-expr[ a && (b || c) ]>',
    'foo(bar([baz]+))',
    '[]'
];

const ROUNDS = 5;
const results = [];

function record(status, sample, detail) {
    results.push({ status, sample, detail });
}

// 1. Failing inputs: every attempt throws the same locatable error and never
//    returns a partial tree; interleaving successful parses must not matter.
for (const { source, offset, message } of FAIL_SAMPLES) {
    const seen = [];

    for (let round = 0; round < ROUNDS; round++) {
        for (const good of OK_SAMPLES) {
            generate(parse(good));
        }

        try {
            parse(source);
            seen.push(null); // a published result means a half tree escaped
        } catch (e) {
            seen.push(`${e.offset}:${e.rawMessage}`);
        }
    }

    const expected = `${offset}:${message}`;
    const stable = seen.length === ROUNDS && seen.every(v => v === expected);
    record(stable ? 'stop' : 'failure', source, stable ? expected : seen.join(' | '));
}

// 2. Successful inputs: repeated parses yield one identical tree and the
//    generated text round-trips back to the same text.
for (const source of OK_SAMPLES) {
    let baseline;
    let roundTripOk = true;

    try {
        baseline = JSON.stringify(parse(source));
        const generated = generate(parse(source));
        roundTripOk = generate(parse(generated)) === generated;

        for (let i = 1; i < ROUNDS; i++) {
            if (JSON.stringify(parse(source)) !== baseline) {
                throw new Error('non-deterministic tree');
            }
        }
    } catch (e) {
        record('failure', source, e.message);
        continue;
    }

    record(roundTripOk ? 'complete' : 'failure', source, roundTripOk ? 'deterministic AST + round trip' : 'round trip drift');
}

// 3. Lazy lexer descriptors: a failed parse keeps the descriptor retryable
//    (no cached half tree), a successful parse caches exactly one AST node,
//    and the next rule starts from a complete boundary.
const lexer = createLexer({
    types: { broken: 'foo(bar(baz | ) qux)' },
    properties: { linked: '<broken>', fine: 'a | b' }
});
const broken = lexer.getType('broken');
let descriptorOk = true;
const descriptorDetail = [];

for (let i = 0; i < ROUNDS; i++) {
    if (!Object.getOwnPropertyDescriptor(broken, 'syntax').get) {
        descriptorOk = false;
        descriptorDetail.push('getter replaced despite failure');
        break;
    }

    try {
        broken.syntax;
        descriptorOk = false;
        descriptorDetail.push('half tree published');
        break;
    } catch (e) {
        descriptorDetail.push(`${e.offset}:${e.rawMessage}`);
    }
}

const fine = lexer.getProperty('fine');
descriptorOk = descriptorOk && fine.syntax.type === 'Group' && fine.syntax === fine.syntax;
const goodLexer = createLexer({ types: { good: 'foo(a+ | b#) [ c && d ]?' } }).getType('good');
const goodAst = goodLexer.syntax;
descriptorOk = descriptorOk && goodLexer.syntax === goodAst && goodLexer.syntax === goodAst;
record(descriptorOk ? 'complete' : 'failure', 'lexer descriptor lifecycle', descriptorDetail.join(' | '));

// Report with locatable per-sample status and a final machine-readable line.
let failures = 0;
for (const { status, sample, detail } of results) {
    if (status === 'failure') {
        failures++;
    }
    console.log(`${status.toUpperCase().padEnd(8)} ${JSON.stringify(sample)} ${detail}`);
}

const summary = {
    rounds: ROUNDS,
    samples: results.length,
    failures,
    status: failures === 0 ? 'complete' : 'failure'
};
console.log(`SUMMARY  ${JSON.stringify(summary)}`);

process.exit(failures === 0 ? 0 : 1);
