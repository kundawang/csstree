import assert from 'assert';
import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'url';
import * as csstree from 'css-tree';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.join(__dirname, '..', '..', 'fixtures', 'bounded');
const readFixture = name => fs.readFileSync(path.join(fixtureDir, name), 'utf8');

const boundaryCss = readFixture('wide-4096.css');
const denseCss = readFixture('wide-8192.css');
const trailingCss = readFixture('trailing-rule.css');
const smallCss = readFixture('small.css');
const manifest = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'manifest.json'), 'utf8'));

const LIMIT = csstree.MAX_DECLARATIONS;
const CODE = csstree.DECLARATION_BUDGET_EXCEEDED;
const jsonOf = ast => JSON.stringify(ast);
const sha256OfAst = ast => crypto.createHash('sha256').update(jsonOf(ast)).digest('hex');

function parseDenseWithLimit(limit) {
    try {
        return { ast: csstree.parse(denseCss, { positions: true, maxDeclarations: limit }) };
    } catch (error) {
        return { error };
    }
}

describe('bounded declaration traversal and recovery (UID 70)', () => {
    it('exposes the fixed 4096 policy and the budget error code', () => {
        assert.strictEqual(LIMIT, 4096);
        assert.strictEqual(CODE, 'DECLARATION_BUDGET_EXCEEDED');
        assert.strictEqual(csstree.UNLIMITED_DECLARATIONS, Number.POSITIVE_INFINITY);
    });

    it('normalizes limit options and accepts aliases', () => {
        assert.strictEqual(csstree.normalizeDeclarationLimit(undefined), Number.POSITIVE_INFINITY);
        assert.strictEqual(csstree.normalizeDeclarationLimit(null), Number.POSITIVE_INFINITY);
        assert.strictEqual(csstree.normalizeDeclarationLimit('2048'), 2048);
        assert.strictEqual(csstree.normalizeDeclarationLimit(4096.9), 4096);
        assert.throws(() => csstree.normalizeDeclarationLimit(-1), TypeError);
        assert.throws(() => csstree.normalizeDeclarationLimit('nope'), TypeError);

        assert.strictEqual(csstree.readDeclarationLimit({ maxDeclarations: 10 }), 10);
        assert.strictEqual(csstree.readDeclarationLimit({ declarationLimit: 11 }), 11);
        assert.strictEqual(csstree.readDeclarationLimit({ maxDeclarationCount: 12 }), 12);
        assert.strictEqual(csstree.readDeclarationLimit({}), Number.POSITIVE_INFINITY);
    });

    it('parses the 4096-declaration boundary identically to the complete parse and the manifest', () => {
        const bounded = csstree.parse(boundaryCss, { positions: true, maxDeclarations: LIMIT });
        const full = csstree.parse(boundaryCss, { positions: true });
        const expected = manifest.expectations.boundary;

        assert.strictEqual(jsonOf(bounded), jsonOf(full));
        // toPlainObject mutates its argument (Lists become arrays), so use
        // fresh trees for the plain-object parity check.
        assert.deepStrictEqual(
            csstree.toPlainObject(csstree.parse(boundaryCss, { positions: true, maxDeclarations: LIMIT })),
            csstree.toPlainObject(csstree.parse(boundaryCss, { positions: true }))
        );
        assert.strictEqual(sha256OfAst(bounded), expected.fingerprint);

        assert.strictEqual(bounded.children.first.block.children.size, 4096);
        assert.strictEqual(bounded.children.last.type, 'Rule');
        assert.strictEqual(bounded.children.last.block.children.size, 1);
        assert.strictEqual(csstree.generate(bounded), expected.generated);
        assert.deepStrictEqual(bounded.children.first.block.children.first.loc.start,
            expected.firstWideDeclarationLoc);
        assert.deepStrictEqual(
            bounded.children.first.block.children.toArray()[LIMIT - 1].loc.start,
            expected.lastWideDeclarationStartLoc
        );
        assert.deepStrictEqual(bounded.children.last.loc.start, expected.trailingRuleStartLoc);
    });

    it('rejects the 8192-declaration sample at declaration #4097 with a located budget error', () => {
        const result = parseDenseWithLimit(LIMIT);

        assert.ok(result.error, 'dense document must throw');
        assert.strictEqual(result.ast, undefined);
        assert.strictEqual(result.error.name, 'SyntaxError');
        assert.ok(result.error instanceof SyntaxError);
        assert.strictEqual(result.error.code, CODE);
        assert.strictEqual(result.error.offset, 40962);
        assert.strictEqual(result.error.line, 1);
        assert.strictEqual(result.error.column, 40963);
        assert.ok(result.error.message.includes('Declaration 4097'));
        assert.deepStrictEqual(result.error.budget, {
            limit: 4096,
            scope: 'rule-block-fragment',
            fragmentOrdinal: 4097,
            acceptedInFragment: 4096,
            documentCount: 4097,
            blockDepth: 1
        });
        assert.strictEqual(result.error.source, denseCss);
    });

    it('does not downgrade the budget error into a recovered Raw half tree', () => {
        const result = parseDenseWithLimit(LIMIT);
        // The error must propagate through every parseWithFallback boundary.
        assert.strictEqual(result.error.code, CODE);
    });

    it('keeps the default parse unlimited for the historical 8192-declaration input', () => {
        const ast = csstree.parse(denseCss, { positions: true });
        assert.strictEqual(ast.children.first.block.children.size, 8192);
        let declarations = 0;
        csstree.walk(ast, {
            visit: 'Declaration',
            enter() {
                declarations++;
            }
        });
        assert.strictEqual(declarations, 8193);
        assert.strictEqual(csstree.generate(ast), manifest.expectations.dense.unboundedGenerated);
    });

    it('restarts counting from zero for the next document after a rejection (same singleton)', () => {
        for (let round = 0; round < 10; round++) {
            const failed = parseDenseWithLimit(LIMIT);
            assert.strictEqual(failed.error.code, CODE);
            assert.strictEqual(failed.error.offset, 40962);

            const following = csstree.parse(trailingCss, { positions: true, maxDeclarations: LIMIT });
            assert.strictEqual(csstree.generate(following), manifest.expectations.trailing.generated);
            assert.deepStrictEqual(following.children.first.loc.start,
                manifest.expectations.trailing.startLoc);

            const boundary = csstree.parse(boundaryCss, { positions: true, maxDeclarations: LIMIT });
            assert.strictEqual(boundary.children.first.block.children.size, 4096);
            assert.strictEqual(csstree.generate(boundary), manifest.expectations.boundary.generated);

            const small = csstree.parse(smallCss, { positions: true, maxDeclarations: LIMIT });
            assert.strictEqual(csstree.generate(small), manifest.expectations.small.generated);
        }
    });

    it('preserves small styles, positions and generation with the budget option', () => {
        for (const sample of manifest.expectations.styles) {
            const bounded = csstree.parse(sample.source, { positions: true, maxDeclarations: LIMIT });
            const full = csstree.parse(sample.source, { positions: true });
            assert.strictEqual(JSON.stringify(bounded), JSON.stringify(full));
            assert.strictEqual(csstree.generate(bounded), sample.generated);
        }

        const small = csstree.parse(smallCss, { positions: true, maxDeclarations: LIMIT });
        assert.deepStrictEqual(small.children.first.block.children.first.loc.start,
            manifest.expectations.small.firstDeclarationLoc);
        assert.strictEqual(csstree.generate(small), manifest.expectations.small.generated);
    });

    it('exposes a complete/stopped/failed status envelope via boundedParse', () => {
        const complete = csstree.boundedParse(boundaryCss, { positions: true });
        assert.strictEqual(complete.status, csstree.BoundedParseStatus.COMPLETE);
        assert.ok(complete.ast);
        assert.strictEqual(complete.declarations, 4097);

        const stopped = csstree.boundedParse(denseCss);
        assert.strictEqual(stopped.status, csstree.BoundedParseStatus.STOPPED);
        assert.strictEqual(stopped.ast, null);
        assert.strictEqual(stopped.error.code, CODE);
        assert.strictEqual(stopped.error.offset, 40962);
        assert.strictEqual(stopped.budget.fragmentOrdinal, 4097);

        const accepted = csstree.boundedParse(denseCss, { positions: true, maxDeclarations: 8192 });
        assert.strictEqual(accepted.status, csstree.BoundedParseStatus.COMPLETE);
        assert.strictEqual(accepted.declarations, 8193);

        const failed = csstree.boundedParse('a{}', { context: 'unknown-context' });
        assert.strictEqual(failed.status, csstree.BoundedParseStatus.FAILED);
        assert.strictEqual(failed.ast, null);
        assert.match(failed.error.message, /Unknown context/);
    });

    it('is independent of call order and interleaving', () => {
        const smallFirst = csstree.boundedParse(smallCss);
        const denseThen = csstree.boundedParse(denseCss);
        const trailingAfter = csstree.boundedParse(trailingCss);
        const boundaryLast = csstree.boundedParse(boundaryCss, { positions: true });

        assert.strictEqual(smallFirst.status, 'complete');
        assert.strictEqual(denseThen.status, 'stopped');
        assert.strictEqual(trailingAfter.status, 'complete');
        assert.strictEqual(csstree.generate(trailingAfter.ast), manifest.expectations.trailing.generated);
        assert.strictEqual(boundaryLast.status, 'complete');
        assert.strictEqual(sha256OfAst(boundaryLast.ast), manifest.expectations.boundary.fingerprint);
    });
});
