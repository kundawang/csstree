// Status-oriented entry point for bounded CSS parsing.
//
// The low-level parse() option `maxDeclarations` keeps the library's
// throw-on-limit contract: a budget violation propagates as a positioned
// SyntaxError with `code === 'DECLARATION_BUDGET_EXCEEDED'`, so no partial
// tree can be returned. This wrapper turns the outcome into an explicit,
// locatable status for long-running services and verification harnesses:
//
//   complete - the document was parsed inside the budget and `ast` is set
//   stopped  - the fixed declaration boundary was reached; parsing halted
//              at the checkpoint and the document was rejected (ast is null)
//   failed   - another parse error or invalid request (ast is null)
//
// Every call builds a fresh per-request budget; no counter or tree is shared
// between calls.
import parse from './parser/index.js';
import walk from './walker/index.js';
import {
    MAX_DECLARATIONS,
    DECLARATION_BUDGET_EXCEEDED,
    isDeclarationBudgetError
} from './parser/declaration-budget.js';

export const BoundedParseStatus = Object.freeze({
    COMPLETE: 'complete',
    STOPPED: 'stopped',
    FAILED: 'failed'
});

const LIMIT_OPTION_KEYS = [
    'maxDeclarations',
    'declarationLimit',
    'maxDeclarationCount',
    'declarationBudget'
];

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

function locateError(error) {
    return {
        name: (error && error.name) || 'Error',
        code: (error && error.code) || null,
        message: (error && error.message) || String(error),
        offset: error && Number.isInteger(error.offset) ? error.offset : null,
        line: error && Number.isInteger(error.line) ? error.line : null,
        column: error && Number.isInteger(error.column) ? error.column : null
    };
}

export function boundedParse(source, options = {}) {
    const document = options.document || options.filename || '<unknown>';
    const hasExplicitLimit = LIMIT_OPTION_KEYS.some(key => options[key] !== undefined);
    const parseOptions = Object.assign({}, options, {
        maxDeclarations: hasExplicitLimit ? options.maxDeclarations : MAX_DECLARATIONS
    });

    try {
        const ast = parse(source, parseOptions);

        return {
            status: BoundedParseStatus.COMPLETE,
            document,
            ast,
            declarations: countDeclarations(ast),
            budget: {
                limit: parseOptions.maxDeclarations
            }
        };
    } catch (error) {
        if (isDeclarationBudgetError(error)) {
            return {
                status: BoundedParseStatus.STOPPED,
                document,
                ast: null,
                code: DECLARATION_BUDGET_EXCEEDED,
                error: locateError(error),
                budget: error.budget || null
            };
        }

        return {
            status: BoundedParseStatus.FAILED,
            document,
            ast: null,
            error: locateError(error)
        };
    }
}

// Naming alias for callers that prefer a verb-first entry point.
export const parseBounded = boundedParse;
