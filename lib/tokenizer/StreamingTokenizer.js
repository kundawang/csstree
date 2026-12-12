// Incremental, chunk-fed CSS tokenizer with per-token error isolation.
//
// This is the streaming state machine for the UID-66 acceptance task. The
// production `tokenize(source, onToken)` in ./index.js lexes one complete
// string; this class feeds it arbitrarily cut segments and reproduces the
// exact whole-input token table (types, global ranges and first-error offsets)
// for *every* chunk pattern, including one-character cuts.
//
// Isolation model
// ---------------
// The accumulated logical source grows as chunks arrive; `cursor` marks the
// start of the token currently being lexed. `_lexOne()` is a line-by-line,
// resumable port of the CSS Syntax scanner in ./index.js. Two rules make
// publication safe:
//
//  1. A lookahead read at or beyond the current source frontier in
//     non-terminal mode signals WAIT: the decision depends on a code point the
//     next segment will provide (e.g. the digit after the dot in `12.`). The
//     attempt is aborted before publishing anything and retried from the same
//     cursor after the next `feed()`.
//  2. A token whose end sits exactly at the current frontier is also held:
//     maximal-munch runs (whitespace, names/escapes, numbers, comments,
//     strings, URLs) may be extended or reclassified by following bytes.
//
// Only tokens whose complete decision is determined by already-available
// code points are published, exactly once, with global offsets. `end()` switches
// to terminal EOF semantics (the same tolerant EOF behavior as `tokenize`),
// flushes the in-flight token and marks the stream finished.
//
// There is no module-level or shared lexer state: each `new StreamingTokenizer()`
// is an independent request, so repeated runs, interleaved samples and fresh
// processes cannot observe cache or previous-request residue.

import tokenNames from './names.js';
import {
    isNewline,
    isName,
    isValidEscape,
    isNumberStart,
    isIdentifierStart,
    isBOM,
    charCodeCategory,
    WhiteSpaceCategory,
    DigitCategory,
    NameStartCategory,
    NonPrintableCategory
} from './char-code-definitions.js';
import {
    cmpStr,
    getNewlineLength,
    findWhiteSpaceEnd,
    consumeEscaped,
    consumeNumber,
    consumeBadUrlRemnants
} from './utils.js';
import * as TYPE from './types.js';

export const STREAM_STATE = Object.freeze({
    IDLE: 'idle',
    STREAMING: 'streaming',
    FINISHED: 'finished',
    FAILED: 'failed'
});

// Internal control signal: the current token attempt needs more source bytes.
const WAIT = Symbol('streaming-tokenizer-wait');

function decodeChunk(chunk, decoderHolder) {
    if (typeof chunk === 'string') {
        return chunk;
    }

    if (chunk === null || chunk === undefined) {
        return '';
    }

    // Buffer / Uint8Array chunks are decoded as one continuous UTF-8 stream so
    // a multi-byte code unit split across binary chunks is not corrupted.
    if (chunk instanceof Uint8Array) {
        if (typeof TextDecoder !== 'undefined') {
            if (decoderHolder.decoder === null) {
                decoderHolder.decoder = new TextDecoder('utf-8');
            }
            return decoderHolder.decoder.decode(chunk, { stream: true });
        }

        if (typeof chunk.toString === 'function') {
            return chunk.toString('utf8');
        }
    }

    return String(chunk);
}

export class StreamingTokenizer {
    /**
     * @param {Object} [options]
     * @param {(token: StreamingToken) => void} [options.onToken] called for every
     *        complete, isolated token with global offsets
     * @param {(error: TokenDiagnostic) => void} [options.onDiagnostic] called for
     *        every locatable lexical parse error attached to a published token
     */
    constructor(options = {}) {
        options = options || {};

        this.options = options;
        this.onToken = typeof options.onToken === 'function' ? options.onToken : null;
        this.onDiagnostic = typeof options.onDiagnostic === 'function' ? options.onDiagnostic : null;

        this.state = STREAM_STATE.IDLE;

        // Accumulated logical source (UTF-16 code units, same offset basis as
        // `tokenize`). The streaming decoder may append decoded text.
        this.source = '';
        // Start offset of the token currently being lexed; a leading BOM is
        // skipped exactly as `tokenize` does.
        this.cursor = 0;
        this.terminal = false;

        // Published, immutable token records in document order.
        this.tokens = [];
        // Published parse-error records with global offsets, in document order.
        this.errors = [];
        // The earliest published error (smallest offset), or null.
        this.firstError = null;

        this._tokenIndex = 0;
        this._chunkCount = 0;
        this._decoderHolder = { decoder: null };
    }

    /** Append one segment. Returns `this` for chaining. Empty segments are ignored. */
    feed(chunk) {
        if (this.state === STREAM_STATE.FINISHED) {
            throw new Error('StreamingTokenizer#feed: stream already ended; create a new StreamingTokenizer for another request');
        }
        if (this.state === STREAM_STATE.FAILED) {
            throw new Error('StreamingTokenizer#feed: stream is in failed state; create a new StreamingTokenizer');
        }

        const text = decodeChunk(chunk, this._decoderHolder);
        this._chunkCount += 1;

        if (text.length === 0) {
            return this;
        }

        this.state = STREAM_STATE.STREAMING;
        this.source += text;

        try {
            this._pump();
        } catch (error) {
            this.state = STREAM_STATE.FAILED;
            throw error;
        }

        return this;
    }

    /**
     * Flush the in-flight token with terminal EOF semantics and finish.
     * Idempotent: repeated calls are a no-op after the first terminal flush.
     */
    end() {
        if (this.state === STREAM_STATE.FINISHED) {
            return this;
        }
        if (this.state === STREAM_STATE.FAILED) {
            throw new Error('StreamingTokenizer#end: stream is in failed state');
        }

        try {
            if (this._decoderHolder.decoder !== null) {
                this.source += this._decoderHolder.decoder.decode();
            }

            this.terminal = true;
            this._pump();
            this.state = STREAM_STATE.FINISHED;
        } catch (error) {
            this.state = STREAM_STATE.FAILED;
            throw error;
        }

        return this;
    }

    finish() {
        return this.end();
    }
    close() {
        return this.end();
    }

    get chunkCount() {
        return this._chunkCount;
    }

    drain() {
        return this.tokens.slice();
    }

    getErrors() {
        return this.errors.slice();
    }

    [Symbol.iterator]() {
        return this.tokens[Symbol.iterator]();
    }

    /**
     * Lex complete tokens from `cursor` until the frontier is reached in a
     * way that requires more data (WAIT) or the stream is exhausted.
     */
    _pump() {
        // Skip a leading BOM once (mirrors `tokenize`'s initial `start`).
        if (this.cursor === 0 && this.source.length > 0 && isBOM(this.source.charCodeAt(0))) {
            this.cursor = 1;
        }

        while (this.cursor < this.source.length) {
            let attempt;

            try {
                attempt = this._lexOne();
            } catch (signal) {
                if (signal === WAIT) {
                    // The current token attempt needs the next segment; cursor
                    // was not advanced, so it is retried over the grown source.
                    return;
                }
                throw signal;
            }

            if (attempt === WAIT) {
                return;
            }

            this._publish(attempt);
            this.cursor = attempt.end;
        }
    }

    /**
     * Read a code point for a lookahead decision. In non-terminal mode a read
     * at/beyond the available frontier means the decision is not yet
     * determinable: suspend the current token. In terminal mode the EOF
     * sentinel 0 matches `tokenize`'s `getCharCode`.
     */
    _peek(offset) {
        if (offset < this.source.length) {
            return this.source.charCodeAt(offset);
        }
        if (this.terminal) {
            return 0;
        }
        throw WAIT;
    }

    /**
     * Lex exactly one token starting at `this.cursor`. Returns
     * `{ type, start, end, diagnostics }` or throws WAIT. This is a faithful
     * port of the consume-token switch in lib/tokenizer/index.js.
     */
    _lexOne() {
        const self = this;
        const source = this.source;
        const sourceLength = source.length;
        const start = this.cursor;
        let offset = start;
        let type;
        const diagnostics = [];

        const report = diagnostic => diagnostics.push(diagnostic);

        // Lookahead reads route through `_peek` so a decision that reaches the
        // growth frontier suspends the token instead of guessing with EOF(0).
        const peekAt = off => self._peek(off);

        // Wait-aware port of consumeName: the escape validity lookahead must
        // suspend when the backslash is the last available code point instead
        // of treating the missing next code point as EOF (which would split
        // an escaped identifier across publications).
        function consumeNameWait(nameOffset) {
            let nameEnd = nameOffset;

            for (; nameEnd < sourceLength; nameEnd++) {
                const nameCode = source.charCodeAt(nameEnd);

                if (isName(nameCode)) {
                    continue;
                }

                if (isValidEscape(nameCode, peekAt(nameEnd + 1))) {
                    nameEnd = consumeEscaped(source, nameEnd) - 1;
                    continue;
                }

                break;
            }

            return nameEnd;
        }

        function consumeNumericToken() {
            offset = consumeNumber(source, offset);

            if (isIdentifierStart(peekAt(offset), peekAt(offset + 1), peekAt(offset + 2))) {
                type = TYPE.Dimension;
                offset = consumeNameWait(offset);
                return;
            }

            if (peekAt(offset) === 0x0025) {
                type = TYPE.Percentage;
                offset++;
                return;
            }

            type = TYPE.Number;
        }

        function consumeIdentLikeToken() {
            const nameStartOffset = offset;
            offset = consumeNameWait(offset);

            if (cmpStr(source, nameStartOffset, offset, 'url') && peekAt(offset) === 0x0028) {
                offset = findWhiteSpaceEnd(source, offset + 1);

                if (peekAt(offset) === 0x0022 || peekAt(offset) === 0x0027) {
                    type = TYPE.Function;
                    offset = nameStartOffset + 4;
                    return;
                }

                consumeUrlToken();
                return;
            }

            if (peekAt(offset) === 0x0028) {
                type = TYPE.Function;
                offset++;
                return;
            }

            type = TYPE.Ident;
        }

        function consumeStringToken(endingCodePoint) {
            if (!endingCodePoint) {
                endingCodePoint = peekAt(offset);
                offset++;
            }

            type = TYPE.String;

            for (; offset < sourceLength; offset++) {
                const code = source.charCodeAt(offset);

                switch (charCodeCategory(code)) {
                    case endingCodePoint:
                        offset++;
                        return;

                    case WhiteSpaceCategory:
                        if (isNewline(code)) {
                            const newlineLength = getNewlineLength(source, offset, code);
                            report({
                                code: 'bad-string-newline',
                                offset,
                                tokenStart: start,
                                tokenEnd: offset + newlineLength
                            });
                            offset += newlineLength;
                            type = TYPE.BadString;
                            return;
                        }
                        break;

                    case 0x005C:
                        if (offset === sourceLength - 1) {
                            // Backslash is the last available code point. In
                            // streaming mode the next segment may carry the
                            // escaped code point; terminal mode falls through
                            // to the tolerant unterminated-string result.
                            if (!self.terminal) {
                                throw WAIT;
                            }
                            break;
                        }

                        const nextCode = peekAt(offset + 1);

                        if (isNewline(nextCode)) {
                            offset += getNewlineLength(source, offset + 1, nextCode);
                        } else if (isValidEscape(code, nextCode)) {
                            offset = consumeEscaped(source, offset) - 1;
                        }
                        break;

                    default:
                        // ordinary content
                }
            }
        }

        function consumeUrlToken() {
            type = TYPE.Url;
            offset = findWhiteSpaceEnd(source, offset);

            for (; offset < sourceLength; offset++) {
                const code = source.charCodeAt(offset);

                switch (charCodeCategory(code)) {
                    case 0x0029:
                        offset++;
                        return;

                    case WhiteSpaceCategory:
                        offset = findWhiteSpaceEnd(source, offset);

                        if (peekAt(offset) === 0x0029 || offset >= sourceLength) {
                            if (offset < sourceLength) {
                                offset++;
                            }
                            return;
                        }

                        {
                            const errorOffset = offset;
                            offset = consumeBadUrlRemnants(source, offset);
                            report({
                                code: 'bad-url-unexpected-code',
                                offset: errorOffset,
                                tokenStart: start,
                                tokenEnd: offset
                            });
                            type = TYPE.BadUrl;
                            return;
                        }

                    case 0x0022:
                    case 0x0027:
                    case 0x0028:
                    case NonPrintableCategory: {
                        const errorOffset = offset;
                        offset = consumeBadUrlRemnants(source, offset);
                        report({
                            code: 'bad-url-unexpected-code',
                            offset: errorOffset,
                            tokenStart: start,
                            tokenEnd: offset
                        });
                        type = TYPE.BadUrl;
                        return;
                    }

                    case 0x005C:
                        if (isValidEscape(code, peekAt(offset + 1))) {
                            offset = consumeEscaped(source, offset) - 1;
                            break;
                        }

                        {
                            const errorOffset = offset;
                            offset = consumeBadUrlRemnants(source, offset);
                            report({
                                code: 'bad-url-invalid-escape',
                                offset: errorOffset,
                                tokenStart: start,
                                tokenEnd: offset
                            });
                            type = TYPE.BadUrl;
                            return;
                        }

                    default:
                        // ordinary URL content
                }
            }
        }

        // The main consume-token dispatch (mirrors tokenize's while body).
        const code = source.charCodeAt(offset);

        switch (charCodeCategory(code)) {
            case WhiteSpaceCategory:
                type = TYPE.WhiteSpace;
                offset = findWhiteSpaceEnd(source, offset + 1);
                break;

            case 0x0022:
                consumeStringToken();
                break;

            case 0x0023:
                if (isName(peekAt(offset + 1)) || isValidEscape(peekAt(offset + 1), peekAt(offset + 2))) {
                    type = TYPE.Hash;
                    offset = consumeNameWait(offset + 1);
                } else {
                    type = TYPE.Delim;
                    offset++;
                }
                break;

            case 0x0027:
                consumeStringToken();
                break;

            case 0x0028:
                type = TYPE.LeftParenthesis;
                offset++;
                break;

            case 0x0029:
                type = TYPE.RightParenthesis;
                offset++;
                break;

            case 0x002B:
                if (isNumberStart(code, peekAt(offset + 1), peekAt(offset + 2))) {
                    consumeNumericToken();
                } else {
                    type = TYPE.Delim;
                    offset++;
                }
                break;

            case 0x002C:
                type = TYPE.Comma;
                offset++;
                break;

            case 0x002D:
                if (isNumberStart(code, peekAt(offset + 1), peekAt(offset + 2))) {
                    consumeNumericToken();
                } else if (peekAt(offset + 1) === 0x002D && peekAt(offset + 2) === 0x003E) {
                    type = TYPE.CDC;
                    offset = offset + 3;
                } else if (isIdentifierStart(code, peekAt(offset + 1), peekAt(offset + 2))) {
                    consumeIdentLikeToken();
                } else {
                    type = TYPE.Delim;
                    offset++;
                }
                break;

            case 0x002E:
                if (isNumberStart(code, peekAt(offset + 1), peekAt(offset + 2))) {
                    consumeNumericToken();
                } else {
                    type = TYPE.Delim;
                    offset++;
                }
                break;

            case 0x002F:
                if (peekAt(offset + 1) === 0x002A) {
                    type = TYPE.Comment;
                    const close = source.indexOf('*/', offset + 2);
                    offset = close === -1 ? sourceLength : close + 2;
                } else {
                    type = TYPE.Delim;
                    offset++;
                }
                break;

            case 0x003A:
                type = TYPE.Colon;
                offset++;
                break;

            case 0x003B:
                type = TYPE.Semicolon;
                offset++;
                break;

            case 0x003C:
                if (peekAt(offset + 1) === 0x0021 &&
                    peekAt(offset + 2) === 0x002D &&
                    peekAt(offset + 3) === 0x002D) {
                    type = TYPE.CDO;
                    offset = offset + 4;
                } else {
                    type = TYPE.Delim;
                    offset++;
                }
                break;

            case 0x0040:
                if (isIdentifierStart(peekAt(offset + 1), peekAt(offset + 2), peekAt(offset + 3))) {
                    type = TYPE.AtKeyword;
                    offset = consumeNameWait(offset + 1);
                } else {
                    type = TYPE.Delim;
                    offset++;
                }
                break;

            case 0x005B:
                type = TYPE.LeftSquareBracket;
                offset++;
                break;

            case 0x005C:
                if (isValidEscape(code, peekAt(offset + 1))) {
                    consumeIdentLikeToken();
                } else {
                    type = TYPE.Delim;
                    offset++;
                }
                break;

            case 0x005D:
                type = TYPE.RightSquareBracket;
                offset++;
                break;

            case 0x007B:
                type = TYPE.LeftCurlyBracket;
                offset++;
                break;

            case 0x007D:
                type = TYPE.RightCurlyBracket;
                offset++;
                break;

            case DigitCategory:
                consumeNumericToken();
                break;

            case NameStartCategory:
                consumeIdentLikeToken();
                break;

            default:
                type = TYPE.Delim;
                offset++;
        }

        // Safety rule 2: a token ending exactly at the growth frontier may
        // still be extended/reclassified by the next segment. Hold it unless
        // the stream is in terminal EOF mode. Note the early WAIT throws above
        // already cover decisions whose lookahead crossed the frontier.
        if (!this.terminal && offset >= sourceLength) {
            throw WAIT;
        }

        return { type, start, end: offset, diagnostics };
    }

    _publish(attempt) {
        const { type, start, end, diagnostics } = attempt;
        const record = {
            index: this._tokenIndex++,
            type,
            name: tokenNames[type] || 'unknown-token',
            start,
            end,
            text: this.source.slice(start, end)
        };

        this.tokens.push(record);

        if (this.onToken !== null) {
            this.onToken(record);
        }

        for (const diagnostic of diagnostics) {
            const error = {
                code: diagnostic.code,
                offset: diagnostic.offset,
                tokenStart: diagnostic.tokenStart,
                tokenEnd: diagnostic.tokenEnd,
                tokenIndex: record.index,
                type: record.type,
                name: record.name
            };

            this.errors.push(error);

            if (this.firstError === null || error.offset < this.firstError.offset) {
                this.firstError = error;
            }

            if (this.onDiagnostic !== null) {
                this.onDiagnostic(error);
            }
        }
    }
}

/**
 * Convenience driver: feed an iterable/array of chunks and flush.
 *
 * @param {Iterable<string|Uint8Array|Buffer>|string} chunks
 * @param {Object} [options] same options as {@link StreamingTokenizer}
 * @returns {{ tokens: StreamingToken[], errors: TokenDiagnostic[], firstError: TokenDiagnostic|null, state: string, chunkCount: number }}
 */
export function tokenizeChunks(chunks, options) {
    const stream = new StreamingTokenizer(options);

    if (typeof chunks === 'string') {
        stream.feed(chunks);
    } else if (chunks !== null && typeof chunks[Symbol.iterator] === 'function') {
        for (const chunk of chunks) {
            stream.feed(chunk);
        }
    } else {
        throw new TypeError('tokenizeChunks: chunks must be a string or an iterable of string/Uint8Array chunks');
    }

    stream.end();

    return {
        tokens: stream.tokens,
        errors: stream.errors,
        firstError: stream.firstError,
        state: stream.state,
        chunkCount: stream.chunkCount
    };
}

/**
 * @typedef {Object} StreamingToken
 * @property {number} index    ordinal in the published table
 * @property {number} type     numeric token type (see `tokenTypes`)
 * @property {string} name     token name (e.g. `bad-url-token`)
 * @property {number} start    global start offset (UTF-16 code units)
 * @property {number} end      global end offset (exclusive)
 * @property {string} text     exact source slice
 */

/**
 * @typedef {Object} TokenDiagnostic
 * @property {string} code          machine-readable error code
 * @property {number} offset       global first-error offset (trigger code point)
 * @property {number} tokenStart    global start of the bad token
 * @property {number} tokenEnd      global end of the bad token (exclusive)
 * @property {number} tokenIndex    index of the published bad token
 * @property {number} type          bad token numeric type
 * @property {string} name          bad token name
 */
