// Structural round-trip repair for the UID 69 acceptance scenario:
// comment-preserving parse option lives in lib/parser + lib/syntax/node,
// while this directory provides the independent node table, the atomic
// round-trip cache and the repeatable verification runner.
export { toNodeTable, diffTables, formatDiffs, assertTableMatches, childList } from './node-table.js';
export {
    FIXED_SAMPLE_ID,
    FIXED_CSS,
    NEXT_STYLE_ID,
    NEXT_STYLE_CSS,
    ORDINARY_SAMPLES,
    ILLEGAL_TREE,
    ILLEGAL_TREE_EXPECTED_ERROR,
    VERIFY_ROUNDS
} from './fixed-sample.js';
export { FIXED_NODE_TABLE } from './fixed-table.js';
export {
    EXPECTED_COMMENT_VALUES,
    EXPECTED_MAIN_BLOCK_SKELETON,
    collectCommentValues,
    collectFunctionNames,
    assertFixedConstructs,
    toArray
} from './fixed-inspect.js';
export { RoundTripStore, createFixedRoundTripStore } from './RoundTripStore.js';
export { runRoundTripVerification } from './verify.js';
