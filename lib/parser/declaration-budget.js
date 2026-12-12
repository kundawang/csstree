// Per-document, per-rule-fragment declaration budget for bounded parsing of
// untrusted stylesheets.
//
// The budget is created fresh for every parse() call and its counter lives on
// the parser instance for that request only. A rule block starts a new
// fragment, so an ultra-wide rule that crosses the limit is rejected at the
// next declaration checkpoint instead of after constructing all of its
// declarations; the exception carries a snapshot of the counters and no AST
// is returned. A later parse() starts from zero again and can never inherit
// the previous request's count or a half-built parent node.

export const MAX_DECLARATIONS = 4096;
export const DECLARATION_BUDGET_EXCEEDED = 'DECLARATION_BUDGET_EXCEEDED';
export const UNLIMITED_DECLARATIONS = Number.POSITIVE_INFINITY;

const LIMIT_OPTION_KEYS = [
    'maxDeclarations',
    'declarationLimit',
    'maxDeclarationCount',
    'declarationBudget'
];

export function normalizeDeclarationLimit(value) {
    if (value === undefined || value === null) {
        return UNLIMITED_DECLARATIONS;
    }

    const limit = Number(value);

    if (limit === UNLIMITED_DECLARATIONS) {
        return UNLIMITED_DECLARATIONS;
    }

    if (!Number.isFinite(limit) || limit < 0) {
        throw new TypeError('maxDeclarations must be a non-negative finite number');
    }

    return Math.floor(limit);
}

export function readDeclarationLimit(options) {
    if (options === null || typeof options !== 'object') {
        return UNLIMITED_DECLARATIONS;
    }

    for (const key of LIMIT_OPTION_KEYS) {
        if (options[key] !== undefined) {
            return normalizeDeclarationLimit(options[key]);
        }
    }

    return UNLIMITED_DECLARATIONS;
}

export function createDeclarationBudget(limit = UNLIMITED_DECLARATIONS) {
    return {
        limit,

        // Declarations accepted in the current rule/block fragment.
        fragmentCount: 0,

        // Declarations accepted during the whole parse() request.
        documentCount: 0,

        blockDepth: 0,

        enterBlock() {
            this.blockDepth++;
            this.fragmentCount = 0;
        },

        leaveBlock() {
            if (this.blockDepth > 0) {
                this.blockDepth--;
            }

            this.fragmentCount = 0;
        }
    };
}

export function isDeclarationBudgetError(error) {
    return error !== null && typeof error === 'object' && error.code === DECLARATION_BUDGET_EXCEEDED;
}
