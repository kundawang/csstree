// Atomic round-trip cache for style trees.
//
// A request is accepted only after the full structural round trip
// (parse -> generate -> parse) has been rebuilt from scratch and matches the
// optional independent table. The verified entry is published with a single
// Map set; a failed request never touches the previous published entry, so
// an illegal tree cannot overwrite the last valid result and a corrected
// request can retry from a complete boundary.
//
// Every `submit` uses local ASTs only: no temporary node is kept on the store
// or shared with the next request. Consumers read defensive clones by
// default; `readShared` returns the cached canonical tree for read-only
// cache-hit identity checks.
import defaultParse from '../parser/index.js';
import defaultGenerate from '../generator/index.js';
import { clone } from '../utils/clone.js';
import { List } from '../utils/List.js';
import { toNodeTable, diffTables } from './node-table.js';
import { FIXED_SAMPLE_ID } from './fixed-sample.js';

function locateError(error) {
    if (!error) {
        return { message: 'unknown error' };
    }

    const info = { message: error.rawMessage || error.message || String(error) };

    if (Number.isInteger(error.offset)) {
        info.offset = error.offset;
    }

    if (Number.isInteger(error.line)) {
        info.line = error.line;
    }

    if (Number.isInteger(error.column)) {
        info.column = error.column;
    }

    return info;
}

function countNodes(node) {
    if (Array.isArray(node) || node instanceof List) {
        const items = node instanceof List ? node.toArray() : node;
        return items.reduce((sum, item) => sum + countNodes(item), 0);
    }

    if (!node || typeof node !== 'object') {
        return 0;
    }

    let count = 1;

    for (const key of Object.keys(node)) {
        if (key === 'loc') {
            continue;
        }

        const value = node[key];

        if (value && typeof value === 'object') {
            count += countNodes(value);
        }
    }

    return count;
}

export class RoundTripStore {
    // options.parseOptions are passed to every parse() call.
    // options.tables is a Map/object of sample id -> independent node table.
    constructor(options = {}) {
        this.parseOptions = options.parseOptions || { comments: true };
        this.tables = options.tables || new Map();
        this._entries = new Map();
        this._events = [];
        this._revisions = new Map();
    }

    get size() {
        return this._entries.size;
    }

    get events() {
        return this._events.slice();
    }

    _expectedTable(id, request) {
        if (request && request.table) {
            return request.table;
        }

        if (this.tables instanceof Map) {
            return this.tables.get(id) || null;
        }

        return this.tables[id] || null;
    }

    _record(event) {
        this._events.push(Object.freeze(Object.assign({ at: this._events.length }, event)));
    }

    // Run one request. Never throws for a bad tree/CSS: failures are returned
    // as `{ status: 'failed' }` with a locatable error and the last-good entry
    // is left intact.
    submit(request) {
        const id = request && request.id;

        if (!id || (typeof request.css !== 'string' && !request.tree)) {
            const error = { message: 'submit() requires { id, css } or { id, tree }' };
            this._record({ id: id || '<unknown>', status: 'failed', error });
            return { status: 'failed', id: id || null, error: locateError(error), retained: false };
        }

        const hadPrevious = this._entries.has(id);
        let css;

        try {
            // 1. Resolve the source text. A tree request is generated first;
            //    an unknown node type throws here with a locatable message.
            if (typeof request.css === 'string') {
                css = request.css;
            } else {
                css = defaultGenerate(request.tree);
            }

            // 2. Build the whole round trip with fresh local trees.
            const firstTree = defaultParse(css, this.parseOptions);
            const generated = defaultGenerate(firstTree);
            const secondTree = defaultParse(generated, this.parseOptions);

            const firstTable = toNodeTable(firstTree);
            const secondTable = toNodeTable(secondTree);

            // 3a. The two sides of the round trip must have identical structure.
            const drift = diffTables(firstTable, secondTable);

            if (drift.length > 0) {
                const error = new Error(`round-trip structure drift (${drift.length} mismatch(es))`);
                error.diffs = drift.slice(0, 12);
                throw error;
            }

            // 3b. The second parse must match the independent table when one is
            //     registered for this id (or supplied on the request).
            const expectedTable = this._expectedTable(id, request);

            if (expectedTable) {
                const mismatches = diffTables(expectedTable, secondTable);

                if (mismatches.length > 0) {
                    const error = new Error(`second parse does not match the independent node table (${mismatches.length} mismatch(es))`);
                    error.diffs = mismatches.slice(0, 12);
                    throw error;
                }
            }

            // 4. Commit atomically: build the entry first, publish with one set.
            const revision = (this._revisions.get(id) || 0) + 1;
            const entry = {
                id,
                revision,
                css,
                generated,
                tree: secondTree,
                table: secondTable
            };

            this._entries.set(id, entry);
            this._revisions.set(id, revision);
            this._record({ id, status: 'complete', revision });

            return {
                status: 'complete',
                id,
                revision,
                generated,
                table: secondTable,
                nodeCount: countNodes(secondTree)
            };
        } catch (error) {
            const info = locateError(error);

            if (error.diffs) {
                info.diffs = error.diffs;
            }

            // No `set` happened on the failure path: the previous valid entry
            // (if any) remains the published result.
            this._record({ id, status: 'failed', error: info });

            return {
                status: 'failed',
                id,
                error: info,
                retained: hadPrevious
            };
        }
    }

    has(id) {
        return this._entries.has(id);
    }

    revisionOf(id) {
        return this._revisions.get(id) || 0;
    }

    // Defensive copy for a consumer: the returned graph can be walked/mutated
    // without affecting the cached canonical tree or another consumer.
    read(id) {
        const entry = this._entries.get(id);

        if (!entry) {
            throw new Error(`No published style tree for id "${id}"; submit a valid request first`);
        }

        return clone(entry.tree);
    }

    // The cached canonical tree itself; both consumers of a cache hit share
    // this reference when they only need to read.
    readShared(id) {
        const entry = this._entries.get(id);

        if (!entry) {
            throw new Error(`No published style tree for id "${id}"; submit a valid request first`);
        }

        return entry.tree;
    }

    tableOf(id) {
        const entry = this._entries.get(id);
        return entry ? entry.table : null;
    }

    generatedOf(id) {
        const entry = this._entries.get(id);
        return entry ? entry.generated : null;
    }

    reset() {
        this._entries.clear();
        this._events.length = 0;
        this._revisions.clear();
    }
}

// Build the store wired to the task's fixed independent table.
export function createFixedRoundTripStore(options = {}) {
    const tables = options.tables || new Map();

    if (!tables.has(FIXED_SAMPLE_ID) && options.fixedTable) {
        tables.set(FIXED_SAMPLE_ID, options.fixedTable);
    }

    return new RoundTripStore({
        parseOptions: options.parseOptions || { comments: true },
        tables
    });
}
