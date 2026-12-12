// Hand-written structural assertions for the fixed sample.
//
// The frozen table (./fixed-table.js) gives the full node-by-node oracle;
// this module pins the facts the task acceptance gates care about directly,
// with assertion messages that name the location (child index / property).
import assert from 'node:assert/strict';
import walk from '../walker/index.js';

export const EXPECTED_COMMENT_VALUES = [
    ' fixed tree: stylesheet header comment ',
    ' fixed tree: at-rule block comment ',
    ' fixed tree: before custom properties ',
    ' fixed tree: between declarations ',
    ' fixed tree: nested rule comment ',
    ' fixed tree: rule block tail comment ',
    ' fixed tree: custom block comment ',
    ' fixed tree: stylesheet footer comment '
];

// Compact ordered skeleton of the escaped selector rule's block. Comment
// labels use the exact comment text trimmed; the nested rule label is the
// parsed selector rendering (`&` + combinator space + class name, the leading
// `.` is consumed as the class delimiter).
export const EXPECTED_MAIN_BLOCK_SKELETON = [
    'Comment:fixed tree: before custom properties',
    'Declaration:--brand-color',
    'Declaration:--brand-gap',
    'Declaration:color!',
    'Declaration:background-image',
    'Comment:fixed tree: between declarations',
    'Declaration:empty-decl',
    'Declaration:margin',
    'Rule:& nested-item',
    'Comment:fixed tree: rule block tail comment'
];

export function toArray(list) {
    return list && typeof list.toArray === 'function' ? list.toArray() : (Array.isArray(list) ? list : []);
}

export function collectCommentValues(ast) {
    const values = [];

    walk(ast, node => {
        if (node.type === 'Comment') {
            values.push(node.value);
        }
    });

    return values;
}

function skeletonLabel(child) {
    if (child.type === 'Comment') {
        return `Comment:${child.value.trim()}`;
    }

    if (child.type === 'Declaration') {
        return `Declaration:${child.property}${child.important === true ? '!' : ''}`;
    }

    if (child.type === 'Rule') {
        const selectorText = toArray(child.prelude.children)
            .map(selector => toArray(selector.children)
                .map(node => node.type === 'NestingSelector' ? '&' : (node.name || node.type))
                .join(''))
            .join(',');

        return `Rule:${selectorText}`;
    }

    return child.type;
}

export function collectFunctionNames(ast) {
    const names = [];

    walk(ast, node => {
        if (node.type === 'Function') {
            names.push(node.name);
        }
    });

    return names;
}

// Assert every required construct and its order on a parsed fixed tree.
export function assertFixedConstructs(ast, label = 'fixed tree') {
    const top = toArray(ast.children);

    assert.equal(top.length, 4, `${label}: stylesheet must have 4 top-level children, got ${top.length}`);
    assert.equal(top[0].type, 'Comment', `${label}: top[0] must be the header comment`);
    assert.equal(top[0].value, EXPECTED_COMMENT_VALUES[0], `${label}: header comment text`);

    const media = top[1];
    assert.equal(media.type, 'Atrule', `${label}: top[1] must be the media at-rule`);
    assert.equal(media.name, 'media', `${label}: at-rule name must be media`);
    assert.ok(media.prelude && media.prelude.type === 'AtrulePrelude', `${label}: media prelude must be parsed`);

    const mediaKids = toArray(media.block.children);
    assert.equal(mediaKids.length, 2, `${label}: media block must hold comment + rule`);
    assert.equal(mediaKids[0].type, 'Comment', `${label}: media block first child is the at-rule comment`);
    assert.equal(mediaKids[0].value, EXPECTED_COMMENT_VALUES[1], `${label}: at-rule comment text`);

    const mainRule = mediaKids[1];
    assert.equal(mainRule.type, 'Rule', `${label}: media block second child is the escaped-id rule`);

    // Escaped identifier survives with its raw escape sequence.
    const selectorNodes = toArray(mainRule.prelude.children)[0];
    const selectorParts = toArray(selectorNodes.children);
    const classSelector = selectorParts.find(node => node.type === 'ClassSelector');
    assert.ok(classSelector, `${label}: escaped class selector missing`);
    assert.equal(
        classSelector.name,
        'escaped\\:sample',
        `${label}: escaped identifier must keep the raw backslash escape`
    );
    assert.equal(selectorParts[selectorParts.length - 1].type, 'PseudoClassSelector', `${label}: :hover pseudo`);
    assert.equal(selectorParts[selectorParts.length - 1].name, 'hover', `${label}: :hover name`);

    const ruleKids = toArray(mainRule.block.children);
    const skeleton = ruleKids.map(skeletonLabel);
    assert.deepEqual(
        skeleton,
        EXPECTED_MAIN_BLOCK_SKELETON,
        `${label}: nested declaration/comment/rule order must match the independent skeleton`
    );

    // Function nodes in declaration values, in source order.
    assert.deepEqual(collectFunctionNames(mainRule), ['rgb', 'linear-gradient'], `${label}: function order`);

    // Empty declaration keeps an empty Value node list.
    const emptyDecl = ruleKids.find(node => node.type === 'Declaration' && node.property === 'empty-decl');
    assert.ok(emptyDecl, `${label}: empty-declaration missing`);
    assert.equal(emptyDecl.value.type, 'Value', `${label}: empty declaration value must be Value`);
    assert.equal(toArray(emptyDecl.value.children).length, 0, `${label}: empty declaration must have zero value children`);

    // Custom properties stay on the Raw path with their preserved text.
    const customColor = ruleKids.find(node => node.type === 'Declaration' && node.property === '--brand-color');
    assert.ok(customColor && customColor.value.type === 'Raw', `${label}: --brand-color must be a Raw custom property`);
    assert.equal(customColor.value.value, ' #1b6ef3', `${label}: custom property raw value preserved`);

    // Supported nesting form (& .nested-item) keeps its ordered declarations.
    const nestedRule = ruleKids.find(node => node.type === 'Rule');
    assert.ok(nestedRule, `${label}: nested rule missing`);
    const nestedProps = toArray(nestedRule.block.children)
        .filter(node => node.type === 'Declaration')
        .map(node => node.property);
    assert.deepEqual(nestedProps, ['color', 'padding'], `${label}: nested declaration order`);

    // Dedicated custom-property block (@theme).
    const theme = top[2];
    assert.equal(theme.type, 'Atrule', `${label}: top[2] must be the @theme custom block`);
    assert.equal(theme.name, 'theme', `${label}: custom block at-rule name`);
    const themeKids = toArray(theme.block.children);
    assert.equal(themeKids[0].type, 'Comment', `${label}: custom block comment first`);
    const themeProps = themeKids
        .filter(node => node.type === 'Declaration')
        .map(node => [node.property, node.value.type, node.value.value]);
    assert.deepEqual(
        themeProps,
        [
            ['--color-primary', 'Raw', ' #0066cc'],
            ['--space-2', 'Raw', ' 0.5rem']
        ],
        `${label}: custom block properties`
    );

    // Every comment in document order.
    assert.deepEqual(collectCommentValues(ast), EXPECTED_COMMENT_VALUES, `${label}: all comments in order`);
}
