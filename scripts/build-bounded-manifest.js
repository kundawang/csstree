// Builds the independent checklist for the bounded declaration gate.
//
// The manifest is computed from the parser at the task baseline and from the
// fixed fixture bytes; it contains only deterministic facts (file hashes,
// declaration counts, source locations, canonical AST fingerprints and
// generated text). The verification gate compares the bounded implementation
// against this manifest, so a within-boundary AST or generated result that
// drifts from the complete (unbounded) parse is caught.
//
// Run: node scripts/build-bounded-manifest.js
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse, generate, walk } from '../lib/index.js';
import {
    DECLARATION_UNIT,
    WIDE_RULE_PREFIX,
    TRAILING_RULE,
    FIXED_LIMIT,
    FIXED_HIGH_DENSITY_DECLARATIONS
} from './build-bounded-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.join(__dirname, '..', 'fixtures', 'bounded');

const readFixture = name => fs.readFileSync(path.join(fixtureDir, name), 'utf8');
const sha256 = content => crypto.createHash('sha256').update(content).digest('hex');
const fingerprint = ast => sha256(JSON.stringify(ast));

function countDeclarations(ast) {
    let count = 0;
    walk(ast, {
        visit: 'Declaration',
        enter() {
            count++;
        }
    });
    return count;
}

function firstWideRule(ast) {
    return ast.children.first;
}

function lastRule(ast) {
    return ast.children.last;
}

const boundaryCss = readFixture('wide-4096.css');
const denseCss = readFixture('wide-8192.css');
const smallCss = readFixture('small.css');
const trailingCss = readFixture('trailing-rule.css');

const boundaryAst = parse(boundaryCss, { positions: true });
const denseAst = parse(denseCss, { positions: true });
const smallAst = parse(smallCss, { positions: true });
const trailingAst = parse(trailingCss, { positions: true });

const boundaryWide = firstWideRule(boundaryAst);
const denseWide = firstWideRule(denseAst);
const boundaryDecls = boundaryWide.block.children.toArray();
const denseDecls = denseWide.block.children.toArray();
const rejectionOffset = WIDE_RULE_PREFIX.length + FIXED_LIMIT * DECLARATION_UNIT.length;
const rejectionLoc = denseDecls[FIXED_LIMIT].loc.start; // 4097th declaration (index 4096)

const smallCases = [
    'a{color:red}',
    '.x { color: red; }',
    '@media (min-width: 1px){a{color:red}}',
    'a:hover{color:red!important}',
    'a { color: red; background: url(x.png); }'
].map(source => {
    const ast = parse(source, { positions: true });
    return {
        source,
        declarations: countDeclarations(ast),
        generated: generate(ast),
        fingerprint: fingerprint(ast)
    };
});

const manifest = {
    schema: 'csstree-bounded-declarations-manifest/v1',
    baselineSha: execSync('git rev-parse HEAD', { cwd: path.join(__dirname, '..') }).toString().trim(),
    policy: {
        option: 'maxDeclarations',
        scope: 'rule-block-fragment',
        fixedLimit: FIXED_LIMIT,
        fixedHighDensityDeclarations: FIXED_HIGH_DENSITY_DECLARATIONS,
        errorCode: 'DECLARATION_BUDGET_EXCEEDED'
    },
    units: {
        declaration: DECLARATION_UNIT,
        wideRulePrefix: WIDE_RULE_PREFIX,
        trailingRule: TRAILING_RULE
    },
    files: {
        boundary: { path: 'wide-4096.css', bytes: Buffer.byteLength(boundaryCss), sha256: sha256(boundaryCss) },
        dense: { path: 'wide-8192.css', bytes: Buffer.byteLength(denseCss), sha256: sha256(denseCss) },
        small: { path: 'small.css', bytes: Buffer.byteLength(smallCss), sha256: sha256(smallCss) },
        trailing: { path: 'trailing-rule.css', bytes: Buffer.byteLength(trailingCss), sha256: sha256(trailingCss) }
    },
    expectations: {
        boundary: {
            sourceLength: boundaryCss.length,
            wideRuleDeclarations: boundaryWide.block.children.size,
            trailingRuleDeclarations: lastRule(boundaryAst).block.children.size,
            documentDeclarations: countDeclarations(boundaryAst),
            firstWideDeclarationLoc: boundaryDecls[0].loc.start,
            lastWideDeclarationStartLoc: boundaryDecls[FIXED_LIMIT - 1].loc.start,
            trailingRuleStartLoc: lastRule(boundaryAst).loc.start,
            fingerprint: fingerprint(boundaryAst),
            generated: generate(boundaryAst)
        },
        dense: {
            sourceLength: denseCss.length,
            wideRuleDeclarations: denseWide.block.children.size,
            documentDeclarationsUnbounded: countDeclarations(denseAst),
            rejection: {
                ordinalInWideRule: FIXED_LIMIT + 1,
                acceptedInWideRule: FIXED_LIMIT,
                offset: rejectionOffset,
                line: rejectionLoc.line,
                column: rejectionLoc.column,
                messageContains: `maxDeclarations limit of ${FIXED_LIMIT}`
            },
            unboundedFingerprint: fingerprint(denseAst),
            unboundedGenerated: generate(denseAst)
        },
        trailing: {
            declarations: countDeclarations(trailingAst),
            startLoc: trailingAst.children.first.loc.start,
            fingerprint: fingerprint(trailingAst),
            generated: generate(trailingAst)
        },
        small: {
            source: smallCss,
            declarations: countDeclarations(smallAst),
            firstDeclarationLoc: smallAst.children.first.block.children.first.loc.start,
            fingerprint: fingerprint(smallAst),
            generated: generate(smallAst)
        },
        styles: smallCases
    }
};

fs.writeFileSync(path.join(fixtureDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`wrote ${path.relative(process.cwd(), path.join(fixtureDir, 'manifest.json'))}`);
console.log(JSON.stringify({
    boundaryFingerprint: manifest.expectations.boundary.fingerprint.slice(0, 16),
    denseRejection: manifest.expectations.dense.rejection,
    smallGenerated: manifest.expectations.small.generated
}, null, 2));
