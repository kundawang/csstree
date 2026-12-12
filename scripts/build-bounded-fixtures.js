// Deterministic fixed samples for the bounded declaration traversal gate
// (UID 70). The samples are the single source of truth consumed by
// scripts/verify-bounded-declarations.js and lib/__tests/bounded-declarations.js.
//
// The high-density sample is one ultra-wide rule containing exactly 8192
// uniform, safe declarations, followed by one independent rule. The boundary
// sample is the same family with exactly 4096 declarations in the wide rule.
// Every declaration is the fixed 10-byte unit `color:red;`, which makes the
// rejection checkpoint locatable by independent offset arithmetic:
//
//   `a{` (2 bytes) + k * `color:red;` (10 bytes)
//   the (4096 + 1)-th declaration starts at offset 2 + 4096 * 10 = 40962
//   (line 1, column 40963).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, '..', 'fixtures', 'bounded');

export const DECLARATION_UNIT = 'color:red;';
export const WIDE_RULE_PREFIX = 'a{';
export const TRAILING_RULE = '.after{margin:0;}';
export const FIXED_LIMIT = 4096;
export const FIXED_HIGH_DENSITY_DECLARATIONS = 8192;

export function wideStylesheet(declarationCount) {
    return WIDE_RULE_PREFIX + DECLARATION_UNIT.repeat(declarationCount) + '}' + TRAILING_RULE;
}

export const SMALL_STYLESHEET = [
    'body {',
    '  color: red;',
    '  margin: 0;',
    '}',
    '.after { margin: 0; }'
].join('\n');

const files = {
    'wide-4096.css': wideStylesheet(FIXED_LIMIT),
    'wide-8192.css': wideStylesheet(FIXED_HIGH_DENSITY_DECLARATIONS),
    'trailing-rule.css': TRAILING_RULE,
    'small.css': SMALL_STYLESHEET
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    fs.mkdirSync(outDir, { recursive: true });

    for (const [name, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(outDir, name), content, 'utf8');
        console.log(`wrote ${path.relative(process.cwd(), path.join(outDir, name))} (${Buffer.byteLength(content, 'utf8')} bytes)`);
    }
}

export { files };
