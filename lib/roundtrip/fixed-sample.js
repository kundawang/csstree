// The single fixed sample used by every acceptance check.
//
// It is intentionally built from the exact construct set called out by the
// task: a top-level at-rule (`@media`) with a prelude and a block, function
// nodes inside declaration values, a custom-property block (`@theme`), an
// empty declaration, an escaped identifier in a selector, and comments at
// every child-stream level (stylesheet, at-rule block, rule block, nested
// rule block and custom block).
//
// The same `FIXED_CSS` string is the only input to the repeated verification:
// the independent oracle is `FIXED_NODE_TABLE` in ./fixed-table.js, which is a
// hand-maintained projection of the expected second parse.
export const FIXED_SAMPLE_ID = 'fixed-structural-roundtrip';

export const FIXED_CSS = [
    '/* fixed tree: stylesheet header comment */',
    '@media screen and (min-width: 480px) {',
    '    /* fixed tree: at-rule block comment */',
    '    .escaped\\:sample:hover {',
    '        /* fixed tree: before custom properties */',
    '        --brand-color: #1b6ef3;',
    '        --brand-gap: 0.5rem;',
    '        color: rgb(27, 110, 243) !important;',
    '        background-image: linear-gradient(90deg, #1b6ef3, #ffffff);',
    '        /* fixed tree: between declarations */',
    '        empty-decl: ;',
    '        margin: 0 auto;',
    '        & .nested-item {',
    '            /* fixed tree: nested rule comment */',
    '            color: #0b3d91;',
    '            padding: 1px 2px;',
    '        }',
    '        /* fixed tree: rule block tail comment */',
    '    }',
    '}',
    '@theme {',
    '    /* fixed tree: custom block comment */',
    '    --color-primary: #0066cc;',
    '    --space-2: 0.5rem;',
    '}',
    '/* fixed tree: stylesheet footer comment */'
].join('\n');

// A different, ordinary complete stylesheet without a custom-property block.
// It must parse/generate/round-trip on its own and must never inherit nodes
// from the fixed sample or from a failed temporary tree.
export const NEXT_STYLE_ID = 'next-ordinary-style';

export const NEXT_STYLE_CSS = [
    '/* ordinary banner */',
    'body {',
    '    font-family: Arial, sans-serif;',
    '    margin: 0;',
    '    padding: 0;',
    '}',
    '.card {',
    '    display: flex;',
    '    gap: 12px;',
    '    border: 1px solid #ddd;',
    '    border-radius: 8px;',
    '}',
    '@media (max-width: 600px) {',
    '    .card {',
    '        flex-direction: column;',
    '    }',
    '}'
].join('\n');

// Ordinary complete styles used by compatibility/parity checks (no custom
// blocks, no comments reliance). Each must be stable through parse ->
// generate -> parse -> generate.
export const ORDINARY_SAMPLES = [
    'body { margin: 0; padding: 0; }',
    '.a, .b > .c[attr="x"]:hover { color: #000; background: url(/i.png) no-repeat; }',
    '@media screen and (min-width: 100px) and (max-width: 900px) { .x { width: 50%; } }',
    '@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }',
    'a { content: "hello"; } b { color: red !important; }'
];

// An illegal TREE (unknown node type). Generating it throws a locatable error
// before any cache entry is published; the previous valid result must remain.
export const ILLEGAL_TREE = {
    type: 'StyleSheet',
    children: [
        {
            type: 'IllegalNode',
            value: 'not a css-tree node'
        }
    ]
};

export const ILLEGAL_TREE_EXPECTED_ERROR = 'Unknown node type: IllegalNode';

// Number of in-process repetitions performed by the verifier. Fresh-process
// repetition is provided by invoking scripts/verify-style-roundtrip.js more
// than once from the shell.
export const VERIFY_ROUNDS = 5;
