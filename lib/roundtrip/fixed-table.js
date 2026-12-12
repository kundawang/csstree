// Independent node table for the fixed structural round-trip sample.
//
// This is the hand-maintained oracle for lib/roundtrip/fixed-sample.js:
// the structure produced by parsing the GENERATED CSS of the fixed tree with
// { comments: true } must deep-match this table node by node (types, order,
// names, properties, values and comment text; locations are not projected).
// It is a fixture, not computed from the parser at verification time: the
// focused test also asserts each required construct explicitly.
export const FIXED_NODE_TABLE = {
    'type': 'StyleSheet',
    'children': [
        {
            'type': 'Comment',
            'value': ' fixed tree: stylesheet header comment '
        },
        {
            'type': 'Atrule',
            'name': 'media',
            'prelude': {
                'type': 'AtrulePrelude',
                'children': [
                    {
                        'type': 'MediaQueryList',
                        'children': [
                            {
                                'type': 'MediaQuery',
                                'modifier': null,
                                'mediaType': 'screen',
                                'condition': {
                                    'type': 'Condition',
                                    'kind': 'media',
                                    'children': [
                                        {
                                            'type': 'Feature',
                                            'kind': 'media',
                                            'name': 'min-width',
                                            'value': {
                                                'type': 'Dimension',
                                                'value': '480',
                                                'unit': 'px'
                                            }
                                        }
                                    ]
                                }
                            }
                        ]
                    }
                ]
            },
            'block': {
                'type': 'Block',
                'children': [
                    {
                        'type': 'Comment',
                        'value': ' fixed tree: at-rule block comment '
                    },
                    {
                        'type': 'Rule',
                        'prelude': {
                            'type': 'SelectorList',
                            'children': [
                                {
                                    'type': 'Selector',
                                    'children': [
                                        {
                                            'type': 'ClassSelector',
                                            'name': 'escaped\\:sample'
                                        },
                                        {
                                            'type': 'PseudoClassSelector',
                                            'name': 'hover',
                                            'children': null
                                        }
                                    ]
                                }
                            ]
                        },
                        'block': {
                            'type': 'Block',
                            'children': [
                                {
                                    'type': 'Comment',
                                    'value': ' fixed tree: before custom properties '
                                },
                                {
                                    'type': 'Declaration',
                                    'important': false,
                                    'property': '--brand-color',
                                    'value': {
                                        'type': 'Raw',
                                        'value': ' #1b6ef3'
                                    }
                                },
                                {
                                    'type': 'Declaration',
                                    'important': false,
                                    'property': '--brand-gap',
                                    'value': {
                                        'type': 'Raw',
                                        'value': ' 0.5rem'
                                    }
                                },
                                {
                                    'type': 'Declaration',
                                    'important': true,
                                    'property': 'color',
                                    'value': {
                                        'type': 'Value',
                                        'children': [
                                            {
                                                'type': 'Function',
                                                'name': 'rgb',
                                                'children': [
                                                    {
                                                        'type': 'Number',
                                                        'value': '27'
                                                    },
                                                    {
                                                        'type': 'Operator',
                                                        'value': ','
                                                    },
                                                    {
                                                        'type': 'Number',
                                                        'value': '110'
                                                    },
                                                    {
                                                        'type': 'Operator',
                                                        'value': ','
                                                    },
                                                    {
                                                        'type': 'Number',
                                                        'value': '243'
                                                    }
                                                ]
                                            }
                                        ]
                                    }
                                },
                                {
                                    'type': 'Declaration',
                                    'important': false,
                                    'property': 'background-image',
                                    'value': {
                                        'type': 'Value',
                                        'children': [
                                            {
                                                'type': 'Function',
                                                'name': 'linear-gradient',
                                                'children': [
                                                    {
                                                        'type': 'Dimension',
                                                        'value': '90',
                                                        'unit': 'deg'
                                                    },
                                                    {
                                                        'type': 'Operator',
                                                        'value': ','
                                                    },
                                                    {
                                                        'type': 'Hash',
                                                        'value': '1b6ef3'
                                                    },
                                                    {
                                                        'type': 'Operator',
                                                        'value': ','
                                                    },
                                                    {
                                                        'type': 'Hash',
                                                        'value': 'ffffff'
                                                    }
                                                ]
                                            }
                                        ]
                                    }
                                },
                                {
                                    'type': 'Comment',
                                    'value': ' fixed tree: between declarations '
                                },
                                {
                                    'type': 'Declaration',
                                    'important': false,
                                    'property': 'empty-decl',
                                    'value': {
                                        'type': 'Value',
                                        'children': []
                                    }
                                },
                                {
                                    'type': 'Declaration',
                                    'important': false,
                                    'property': 'margin',
                                    'value': {
                                        'type': 'Value',
                                        'children': [
                                            {
                                                'type': 'Number',
                                                'value': '0'
                                            },
                                            {
                                                'type': 'Identifier',
                                                'name': 'auto'
                                            }
                                        ]
                                    }
                                },
                                {
                                    'type': 'Rule',
                                    'prelude': {
                                        'type': 'SelectorList',
                                        'children': [
                                            {
                                                'type': 'Selector',
                                                'children': [
                                                    {
                                                        'type': 'NestingSelector'
                                                    },
                                                    {
                                                        'type': 'Combinator',
                                                        'name': ' '
                                                    },
                                                    {
                                                        'type': 'ClassSelector',
                                                        'name': 'nested-item'
                                                    }
                                                ]
                                            }
                                        ]
                                    },
                                    'block': {
                                        'type': 'Block',
                                        'children': [
                                            {
                                                'type': 'Comment',
                                                'value': ' fixed tree: nested rule comment '
                                            },
                                            {
                                                'type': 'Declaration',
                                                'important': false,
                                                'property': 'color',
                                                'value': {
                                                    'type': 'Value',
                                                    'children': [
                                                        {
                                                            'type': 'Hash',
                                                            'value': '0b3d91'
                                                        }
                                                    ]
                                                }
                                            },
                                            {
                                                'type': 'Declaration',
                                                'important': false,
                                                'property': 'padding',
                                                'value': {
                                                    'type': 'Value',
                                                    'children': [
                                                        {
                                                            'type': 'Dimension',
                                                            'value': '1',
                                                            'unit': 'px'
                                                        },
                                                        {
                                                            'type': 'Dimension',
                                                            'value': '2',
                                                            'unit': 'px'
                                                        }
                                                    ]
                                                }
                                            }
                                        ]
                                    }
                                },
                                {
                                    'type': 'Comment',
                                    'value': ' fixed tree: rule block tail comment '
                                }
                            ]
                        }
                    }
                ]
            }
        },
        {
            'type': 'Atrule',
            'name': 'theme',
            'prelude': null,
            'block': {
                'type': 'Block',
                'children': [
                    {
                        'type': 'Comment',
                        'value': ' fixed tree: custom block comment '
                    },
                    {
                        'type': 'Declaration',
                        'important': false,
                        'property': '--color-primary',
                        'value': {
                            'type': 'Raw',
                            'value': ' #0066cc'
                        }
                    },
                    {
                        'type': 'Declaration',
                        'important': false,
                        'property': '--space-2',
                        'value': {
                            'type': 'Raw',
                            'value': ' 0.5rem'
                        }
                    }
                ]
            }
        },
        {
            'type': 'Comment',
            'value': ' fixed tree: stylesheet footer comment '
        }
    ]
}
;
