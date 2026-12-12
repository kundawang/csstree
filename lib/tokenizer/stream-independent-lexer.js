// Independent CSS Syntax Level 3 lexical table for the UID-66 gate.
//
// This module is deliberately written from the specification and imports NOTHING
// from the csstree tokenizer under test. It is the "independent lexer table"
// oracle used by scripts/verify-tokenizer-stream.js to anchor the hand-written
// expected table and to spot any shared-blindness in the streaming driver.
//
// It implements the token shapes exercised by the UID-66 fixed sample (and the
// nearby compatibility corpus): whitespace, comments, quoted strings with
// escapes/newline recovery, ident/function/at-keyword/hash-like starts,
// numbers/dimensions/percentages, URL tokens with bad-url recovery and the
// single- and multi-character punctuation tokens. Offsets are UTF-16 code units.

const NAMES = [
    'EOF-token',
    'ident-token',
    'function-token',
    'at-keyword-token',
    'hash-token',
    'string-token',
    'bad-string-token',
    'url-token',
    'bad-url-token',
    'delim-token',
    'number-token',
    'percentage-token',
    'dimension-token',
    'whitespace-token',
    'CDO-token',
    'CDC-token',
    'colon-token',
    'semicolon-token',
    'comma-token',
    '[-token',
    ']-token',
    '(-token',
    ')-token',
    '{-token',
    '}-token',
    'comment-token'
];

function isDigit(c) {
    return c >= 0x30 && c <= 0x39;
}
function isHexDigit(c) {
    return isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
}
function isUpper(c) {
    return c >= 0x41 && c <= 0x5A;
}
function isLetter(c) {
    return (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A);
}
function isNameStart(c) {
    return isLetter(c) || c >= 0x80 || c === 0x5F;
}
function isName(c) {
    return isNameStart(c) || isDigit(c) || c === 0x2D;
}
function isNewline(c) {
    return c === 0x0A || c === 0x0D || c === 0x0C;
}
function isWhiteSpace(c) {
    return isNewline(c) || c === 0x20 || c === 0x09;
}
function isNonPrintable(c) {
    return (c >= 0x00 && c <= 0x08) || c === 0x0B || (c >= 0x0E && c <= 0x1F) || c === 0x7F;
}
function isValidEscape(first, second) {
    return first === 0x5C && !isNewline(second) && second !== 0;
}
function newlineLength(src, offset, code) {
    return code === 0x0D && src.charCodeAt(offset + 1) === 0x0A ? 2 : 1;
}

/**
 * Lex `source` independently.
 * @returns {{ tokens: Array<[string, number, number]>, errors: Array<{code:string,offset:number,tokenStart:number,tokenEnd:number}> }}
 */
export function independentLex(source) {
    source = String(source || '');
    const n = source.length;
    const codeAt = offset => (offset < n ? source.charCodeAt(offset) : 0);

    const tokens = [];
    const errors = [];

    const push = (name, start, end) => tokens.push([name, start, end]);
    const pushError = (code, offset, tokenStart, tokenEnd) =>
        errors.push({ code, offset, tokenStart, tokenEnd });

    // Consume a valid escape starting at a backslash already at `offset`.
    // Returns the offset just past the consumed escape.
    function consumeEscaped(offset) {
        offset += 2; // backslash + escaped code point
        if (isHexDigit(codeAt(offset - 1))) {
            let consumed = 0;
            while (consumed < 5 && isHexDigit(codeAt(offset))) {
                offset++;
                consumed++;
            }
            const c = codeAt(offset);
            if (isWhiteSpace(c)) {
                offset += newlineLength(source, offset, c);
            }
        }
        return offset;
    }

    function consumeName(offset) {
        for (; offset < n; offset++) {
            const c = source.charCodeAt(offset);
            if (isName(c)) {
                continue;
            }
            if (isValidEscape(c, codeAt(offset + 1))) {
                offset = consumeEscaped(offset) - 1;
                continue;
            }
            break;
        }
        return offset;
    }

    function consumeNumber(offset) {
        let c = source.charCodeAt(offset);

        // Optional leading sign.
        if (c === 0x2B || c === 0x2D) {
            offset += 1;
            c = source.charCodeAt(offset);
        }

        // Integer part.
        if (isDigit(c)) {
            offset += 1;
            while (offset < n && isDigit(source.charCodeAt(offset))) {
                offset++;
            }
            c = codeAt(offset);
        }

        // Fractional part: `.` followed by a digit.
        if (c === 0x2E && isDigit(codeAt(offset + 1))) {
            offset += 2;
            while (offset < n && isDigit(source.charCodeAt(offset))) {
                offset++;
            }
        }

        // Exponent: e/E, optional sign, required digit.
        if ((source.charCodeAt(offset) | 32) === 0x65) {
            let p = offset + 1;
            let c2 = source.charCodeAt(p);

            if (c2 === 0x2D || c2 === 0x2B) {
                p += 1;
                c2 = source.charCodeAt(p);
            }

            if (isDigit(c2)) {
                offset = p + 1;
                while (offset < n && isDigit(source.charCodeAt(offset))) {
                    offset++;
                }
            }
        }

        return offset;
    }

    function consumeString(quote, start) {
        // `start` is the offset of the opening quote; consume it.
        let offset = start + 1;
        for (; offset < n; offset++) {
            const c = source.charCodeAt(offset);
            if (c === quote) {
                push('string-token', start, offset + 1);
                return offset + 1;
            }
            if (isWhiteSpace(c) && isNewline(c)) {
                const len = newlineLength(source, offset, c);
                pushError('bad-string-newline', offset, start, offset + len);
                push('bad-string-token', start, offset + len);
                return offset + len;
            }
            if (c === 0x5C) {
                if (offset === n - 1) {
                    // trailing backslash at EOF: string ends tolerantly at EOF
                    break;
                }
                const next = codeAt(offset + 1);
                if (isNewline(next)) {
                    offset += newlineLength(source, offset + 1, next) - 1;
                } else if (isValidEscape(c, next)) {
                    offset = consumeEscaped(offset) - 1;
                }
            }
        }
        push('string-token', start, n);
        return n;
    }

    function consumeBadUrlRemnants(offset) {
        for (; offset < n; offset++) {
            const c = source.charCodeAt(offset);
            if (c === 0x29) {
                return offset + 1;
            }
            if (isValidEscape(c, codeAt(offset + 1))) {
                offset = consumeEscaped(offset) - 1;
            }
        }
        return n;
    }

    function consumeUrl(urlStart, bodyOffset) {
        let offset = bodyOffset;
        offset = skipWs(offset);
        for (; offset < n; offset++) {
            const c = source.charCodeAt(offset);
            if (c === 0x29) {
                push('url-token', urlStart, offset + 1);
                return offset + 1;
            }
            if (isWhiteSpace(c)) {
                offset = skipWs(offset);
                if (codeAt(offset) === 0x29 || offset >= n) {
                    if (offset < n) {
                        offset++;
                    }
                    push('url-token', urlStart, offset);
                    return offset;
                }
                const errOffset = offset;
                const end = consumeBadUrlRemnants(offset);
                pushError('bad-url-unexpected-code', errOffset, urlStart, end);
                push('bad-url-token', urlStart, end);
                return end;
            }
            if (c === 0x22 || c === 0x27 || c === 0x28 || isNonPrintable(c)) {
                const errOffset = offset;
                const end = consumeBadUrlRemnants(offset);
                pushError('bad-url-unexpected-code', errOffset, urlStart, end);
                push('bad-url-token', urlStart, end);
                return end;
            }
            if (c === 0x5C) {
                if (isValidEscape(c, codeAt(offset + 1))) {
                    offset = consumeEscaped(offset) - 1;
                    continue;
                }
                const errOffset = offset;
                const end = consumeBadUrlRemnants(offset);
                pushError('bad-url-invalid-escape', errOffset, urlStart, end);
                push('bad-url-token', urlStart, end);
                return end;
            }
        }
        push('url-token', urlStart, n);
        return n;
    }

    function skipWs(offset) {
        while (offset < n && isWhiteSpace(source.charCodeAt(offset))) {
            offset++;
        }
        return offset;
    }

    function cmpUrl(start, end) {
        if (end - start !== 3) {
            return false;
        }
        for (let k = 0; k < 3; k++) {
            let c = source.charCodeAt(start + k);
            if (isUpper(c)) {
                c |= 32;
            }
            if (c !== 'url'.charCodeAt(k)) {
                return false;
            }
        }
        return true;
    }

    function identStartAt(o) {
        const c = codeAt(o);
        if (isNameStart(c)) {
            return true;
        }
        if (c === 0x2D) {
            const s = codeAt(o + 1);
            return isNameStart(s) || s === 0x2D || isValidEscape(s, codeAt(o + 2));
        }
        return isValidEscape(c, codeAt(o + 1));
    }

    // BOM
    let i = source.charCodeAt(0) === 0xFEFF ? 1 : 0;

    while (i < n) {
        const c = source.charCodeAt(i);

        if (isWhiteSpace(c)) {
            const start = i;
            i = skipWs(i + 1);
            push('whitespace-token', start, i);
            continue;
        }

        if (c === 0x2F && codeAt(i + 1) === 0x2A) {
            const start = i;
            const close = source.indexOf('*/', i + 2);
            i = close === -1 ? n : close + 2;
            push('comment-token', start, i);
            continue;
        }

        if (c === 0x22 || c === 0x27) {
            i = consumeString(c, i);
            continue;
        }

        if (c === 0x28) {
            push('(-token', i, i + 1); i++; continue;
        }
        if (c === 0x29) {
            push(')-token', i, i + 1); i++; continue;
        }
        if (c === 0x7B) {
            push('{-token', i, i + 1); i++; continue;
        }
        if (c === 0x7D) {
            push('}-token', i, i + 1); i++; continue;
        }
        if (c === 0x5B) {
            push('[-token', i, i + 1); i++; continue;
        }
        if (c === 0x5D) {
            push(']-token', i, i + 1); i++; continue;
        }
        if (c === 0x3A) {
            push('colon-token', i, i + 1); i++; continue;
        }
        if (c === 0x3B) {
            push('semicolon-token', i, i + 1); i++; continue;
        }
        if (c === 0x2C) {
            push('comma-token', i, i + 1); i++; continue;
        }

        if (c === 0x3C && codeAt(i + 1) === 0x21 && codeAt(i + 2) === 0x2D && codeAt(i + 3) === 0x2D) {
            push('CDO-token', i, i + 4); i += 4; continue;
        }
        if (c === 0x2D && codeAt(i + 1) === 0x2D && codeAt(i + 2) === 0x3E) {
            push('CDC-token', i, i + 3); i += 3; continue;
        }

        if (c === 0x23) {
            if (isName(codeAt(i + 1)) || isValidEscape(codeAt(i + 1), codeAt(i + 2))) {
                const end = consumeName(i + 1);
                push('hash-token', i, end);
                i = end;
            } else {
                push('delim-token', i, i + 1); i++;
            }
            continue;
        }

        if (c === 0x40 && identStartAt(i + 1)) {
            const end = consumeName(i + 1);
            push('at-keyword-token', i, end);
            i = end;
            continue;
        }

        if (c === 0x2B || c === 0x2D || c === 0x2E || isDigit(c)) {
            const numberStart = c === 0x2B || c === 0x2D
                ? (isDigit(codeAt(i + 1)) || (codeAt(i + 1) === 0x2E && isDigit(codeAt(i + 2))))
                : (isDigit(c) || (c === 0x2E && isDigit(codeAt(i + 1))));
            if (numberStart) {
                const numEnd = consumeNumber(i);
                if (identStartAt(numEnd)) {
                    const end = consumeName(numEnd);
                    push('dimension-token', i, end);
                    i = end;
                } else if (codeAt(numEnd) === 0x25) {
                    push('percentage-token', i, numEnd + 1);
                    i = numEnd + 1;
                } else {
                    push('number-token', i, numEnd);
                    i = numEnd;
                }
                continue;
            }
            // fall through to ident/delim handling for '-'
        }

        if (identStartAt(i)) {
            const nameEnd = consumeName(i);
            if (cmpUrl(i, nameEnd) && codeAt(nameEnd) === 0x28) {
                let p = skipWs(nameEnd + 1);
                if (codeAt(p) === 0x22 || codeAt(p) === 0x27) {
                    push('function-token', i, nameEnd + 4);
                    i = nameEnd + 4;
                } else {
                    i = consumeUrl(i, nameEnd + 1);
                }
                continue;
            }
            if (codeAt(nameEnd) === 0x28) {
                push('function-token', i, nameEnd + 1);
                i = nameEnd + 1;
                continue;
            }
            push('ident-token', i, nameEnd);
            i = nameEnd;
            continue;
        }

        // Anything else is a delim token (including a lone invalid backslash,
        // `/` not followed by `*`, `<` without `!--`, etc.).
        push('delim-token', i, i + 1);
        i++;
    }

    return { tokens, errors, names: NAMES };
}
