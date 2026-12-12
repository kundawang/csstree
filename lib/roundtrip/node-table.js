// Compact, position-free projection of a css-tree AST into a plain node table.
//
// The projection keeps every JSON-safe field of every node (type, names,
// properties, values, units, flags and the exact ordered children) and drops
// only `loc` locations. List instances are projected as arrays. The result is
// the shape compared against the hand-maintained independent node table
// (./fixed-table.js).
import { List } from '../utils/List.js';

export function childList(children) {
    if (!children) {
        return [];
    }

    if (children instanceof List) {
        return children.toArray();
    }

    return Array.isArray(children) ? children : [];
}

export function toNodeTable(node) {
    if (Array.isArray(node) || node instanceof List) {
        return childList(node).map(toNodeTable);
    }

    if (node === null || typeof node !== 'object') {
        return node;
    }

    const table = {};

    for (const key of Object.keys(node)) {
        if (key === 'loc') {
            continue;
        }

        const value = node[key];

        if (value === undefined) {
            continue;
        }

        table[key] = typeof value === 'object' ? toNodeTable(value) : value;
    }

    return table;
}

function preview(value) {
    const text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value);
    return text.length > 80 ? text.slice(0, 77) + '...' : text;
}

// Compare two projected tables. Returns a list of locatable mismatches, each
// with a JSON-pointer-like `path` (e.g. `/children/2/block/children/1/property`).
export function diffTables(expected, actual, path = '') {
    const diffs = [];

    if (expected === actual) {
        return diffs;
    }

    if (Array.isArray(expected) || Array.isArray(actual)) {
        const eArr = Array.isArray(expected) ? expected : [];
        const aArr = Array.isArray(actual) ? actual : [];
        const length = Math.max(eArr.length, aArr.length);

        for (let i = 0; i < length; i++) {
            const childPath = `${path}/children/${i}`;

            if (i >= eArr.length) {
                diffs.push({ path: childPath, kind: 'extra-node', expected: '<missing>', actual: preview(aArr[i]) });
            } else if (i >= aArr.length) {
                diffs.push({ path: childPath, kind: 'missing-node', expected: preview(eArr[i]), actual: '<missing>' });
            } else {
                diffs.push(...diffTables(eArr[i], aArr[i], childPath));
            }
        }

        return diffs;
    }

    if (expected && actual && typeof expected === 'object' && typeof actual === 'object') {
        const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);

        for (const key of keys) {
            const nextPath = `${path}/${key}`;

            if (!(key in expected)) {
                diffs.push({ path: nextPath, kind: 'unexpected-field', expected: '<absent>', actual: preview(actual[key]) });
            } else if (!(key in actual)) {
                diffs.push({ path: nextPath, kind: 'missing-field', expected: preview(expected[key]), actual: '<absent>' });
            } else {
                diffs.push(...diffTables(expected[key], actual[key], nextPath));
            }
        }

        return diffs;
    }

    diffs.push({
        path: path || '/',
        kind: 'value-mismatch',
        expected: preview(expected),
        actual: preview(actual)
    });

    return diffs;
}

export function formatDiffs(diffs, limit = 12) {
    const shown = diffs.slice(0, limit).map(d =>
        `  - ${d.path} ${d.kind}: expected ${d.expected}, got ${d.actual}`
    );

    if (diffs.length > limit) {
        shown.push(`  - ... ${diffs.length - limit} more mismatch(es)`);
    }

    return shown.join('\n');
}

export function assertTableMatches(expected, actual, label = 'node table') {
    const diffs = diffTables(expected, actual);

    if (diffs.length > 0) {
        const error = new Error(`${label} does not match the independent node table (${diffs.length} mismatch(es)):\n${formatDiffs(diffs)}`);
        error.diffs = diffs;
        throw error;
    }
}
