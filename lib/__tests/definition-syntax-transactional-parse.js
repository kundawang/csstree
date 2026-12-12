import assert from 'assert';
import { createLexer, definitionSyntax } from 'css-tree';

const { parse, generate } = definitionSyntax;

// Fixed sample set: nested functions, groups, multipliers, empty branches and
// error positions. Every case is run repeatedly and interleaved with other
// inputs, so the result can't depend on caching, call order or residue from a
// previous request.
const BAD_SAMPLES = [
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

const GOOD_SAMPLES = [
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

describe('definitionSyntax.parse() transactional parsing', () => {
    describe('failure never publishes a half-built tree', () => {
        for (const { source, offset, message } of BAD_SAMPLES) {
            it(`throws on ${JSON.stringify(source)} at a locatable offset`, () => {
                assert.throws(
                    () => parse(source),
                    err => err.name === 'SyntaxError' &&
                        err.rawMessage === message &&
                        err.offset === offset
                );
            });
        }

        it('reports the position of the offending token, not the group start', () => {
            // regression: `scanner.pos -= prevTokenPos` produced offset 1 for
            // any trailing/empty combinator regardless of its real position
            assert.throws(
                () => parse('a | | b'),
                err => err.offset === 3 && err.rawMessage === 'Unexpected combinator'
            );

            assert.throws(
                () => parse('foo(bar(baz | ) qux)'),
                err => err.offset === 13 && err.rawMessage === 'Unexpected combinator'
            );
        });
    });

    describe('retry starts from a complete boundary', () => {
        for (const { source, offset, message } of BAD_SAMPLES) {
            it(`repeated parsing of ${JSON.stringify(source)} yields one stable error`, () => {
                const errors = [];

                for (let i = 0; i < 5; i++) {
                    try {
                        parse(source);
                        errors.push(null);
                    } catch (e) {
                        errors.push({ offset: e.offset, message: e.rawMessage });
                    }
                }

                // every attempt fails, no attempt returns a half tree
                assert.strictEqual(errors.length, 5);
                assert.ok(errors.every(Boolean));
                assert.ok(errors.every(e => e.offset === offset && e.message === message));
            });
        }

        it('does not depend on call order or residue from previous requests', () => {
            for (let round = 0; round < 3; round++) {
                for (const good of GOOD_SAMPLES) {
                    generate(parse(good));
                }

                for (const { source, offset } of BAD_SAMPLES) {
                    try {
                        parse(source);
                        assert.fail('should throw');
                    } catch (e) {
                        assert.strictEqual(e.offset, offset);
                    }
                }
            }
        });
    });

    describe('successful parsing is deterministic and compatible', () => {
        for (const source of GOOD_SAMPLES) {
            it(`${JSON.stringify(source)} parses into one stable tree`, () => {
                const first = JSON.stringify(parse(source));

                for (let i = 0; i < 4; i++) {
                    assert.strictEqual(JSON.stringify(parse(source)), first);
                }
            });

            it(`${JSON.stringify(source)} survives a generate round trip`, () => {
                const generated = generate(parse(source));
                assert.strictEqual(generate(parse(generated)), generated);
            });
        }

        it('keeps multipliers, groups and nested functions in the generated text', () => {
            assert.strictEqual(
                generate(parse('foo(bar(baz) | qux)+ [ a && b ]#?')),
                'foo( bar( baz ) | qux )+ [ a && b ]#?'
            );
        });
    });

    describe('lazy lexer descriptors', () => {
        it('a failed parse keeps the descriptor retryable and never caches a half tree', () => {
            const lexer = createLexer({
                types: { broken: 'foo(bar(baz | ) qux)' },
                properties: { linked: '<broken>', fine: 'a | b' }
            });
            const descriptor = lexer.getType('broken');

            for (let i = 0; i < 4; i++) {
                // the lazy getter is retained while parsing keeps failing, so
                // each access restarts the whole parse from a clean boundary
                const kind = Object.getOwnPropertyDescriptor(descriptor, 'syntax').get
                    ? 'getter'
                    : 'value';
                assert.strictEqual(kind, 'getter');

                try {
                    descriptor.syntax;
                    assert.fail('should throw');
                } catch (e) {
                    assert.strictEqual(e.offset, 13);
                    assert.strictEqual(e.rawMessage, 'Unexpected combinator');
                }
            }

            // the next rule starts from a complete boundary and still works
            const fine = lexer.getProperty('fine');
            assert.strictEqual(fine.syntax.type, 'Group');
            assert.strictEqual(fine.syntax, fine.syntax);

            // error propagation through the matching entry is deterministic too
            for (let i = 0; i < 3; i++) {
                assert.throws(
                    () => lexer.matchProperty('linked', 'test'),
                    e => e.offset === 13 && e.rawMessage === 'Unexpected combinator'
                );
            }
        });

        it('a successful parse publishes exactly one cached AST node', () => {
            const lexer = createLexer({ types: { good: 'foo(a+ | b#) [ c && d ]?' } });
            const descriptor = lexer.getType('good');
            const first = descriptor.syntax;

            assert.strictEqual(Object.getOwnPropertyDescriptor(descriptor, 'syntax').get, undefined);
            assert.strictEqual(descriptor.syntax, first);
            assert.strictEqual(descriptor.syntax, first);
        });
    });
});
