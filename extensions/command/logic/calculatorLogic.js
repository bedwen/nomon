/**
 * extensions/command/logic/calculatorLogic.js
 *
 * Pure, GI-free recursive-descent arithmetic expression parser and evaluator.
 * Strictly zero dynamic code execution (no eval, no Function constructor).
 *
 * Supports:
 * - Operators: +, -, *, /, %, ^ (right-associative exponentiation)
 * - Parentheses and unary +/-
 * - Decimals and scientific notation (e.g. 1.5e3)
 * - Percentages:
 *   - Standalone: `50%` -> 0.5
 *   - Additive percentage: `200 + 15%` -> 230, `200 - 10%` -> 180
 *   - Phrase form: `15% of 200` -> 30
 * - Safe math functions: sqrt, abs, round, floor, ceil, min, max, pow, log, ln, sin, cos, tan
 * - Constants: pi, e
 */

export const MAX_EXPRESSION_LENGTH = 200;
export const MAX_RECURSION_DEPTH = 48;
export const MAX_TOKENS = 160;

const CONSTANTS = Object.freeze({
    pi: Math.PI,
    e: Math.E,
});

const FUNCTIONS = Object.freeze({
    sqrt: {
        minArgs: 1,
        maxArgs: 1,
        fn: ([x]) => {
            if (x < 0)
                throw new Error('Square root of negative number');
            return Math.sqrt(x);
        },
    },
    abs: {minArgs: 1, maxArgs: 1, fn: ([x]) => Math.abs(x)},
    round: {
        minArgs: 1,
        maxArgs: 2,
        fn: ([x, decimals = 0]) => {
            if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12)
                throw new Error('Invalid rounding precision');
            const factor = 10 ** decimals;
            return Math.round((x + Number.EPSILON) * factor) / factor;
        },
    },
    floor: {minArgs: 1, maxArgs: 1, fn: ([x]) => Math.floor(x)},
    ceil: {minArgs: 1, maxArgs: 1, fn: ([x]) => Math.ceil(x)},
    min: {minArgs: 2, maxArgs: 16, fn: args => Math.min(...args)},
    max: {minArgs: 2, maxArgs: 16, fn: args => Math.max(...args)},
    pow: {minArgs: 2, maxArgs: 2, fn: ([a, b]) => Math.pow(a, b)},
    log: {
        minArgs: 1,
        maxArgs: 1,
        fn: ([x]) => {
            if (x <= 0)
                throw new Error('Logarithm domain error');
            return Math.log10(x);
        },
    },
    ln: {
        minArgs: 1,
        maxArgs: 1,
        fn: ([x]) => {
            if (x <= 0)
                throw new Error('Natural logarithm domain error');
            return Math.log(x);
        },
    },
    sin: {minArgs: 1, maxArgs: 1, fn: ([x]) => Math.sin(x)},
    cos: {minArgs: 1, maxArgs: 1, fn: ([x]) => Math.cos(x)},
    tan: {minArgs: 1, maxArgs: 1, fn: ([x]) => Math.tan(x)},
});

/**
 * Formats a finite numeric result cleanly, removing floating-point noise
 * (e.g. `0.1 + 0.2` -> `"0.3"`) while keeping large/tiny values readable.
 *
 * @param {number} value
 * @returns {string}
 */
export function formatCalculatorNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return '';

    const normalized = Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value;
    if (normalized === 0)
        return '0';

    const abs = Math.abs(normalized);
    if (abs >= 1e12 || (abs > 0 && abs < 1e-7))
        return normalized.toExponential(6).replace(/\.?0+e/, 'e');

    // Use 12 significant digits to eliminate IEEE-754 representation artifacts
    const rounded = Number(normalized.toPrecision(12));
    return String(rounded);
}

/**
 * Tokenizes a sanitized arithmetic expression.
 *
 * @param {string} input
 * @returns {Array<{type: string, value: string|number}>}
 */
function tokenize(input) {
    const tokens = [];
    let i = 0;
    const len = input.length;

    while (i < len) {
        if (tokens.length > MAX_TOKENS)
            throw new Error('Expression too complex');

        const ch = input[i];
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
            i += 1;
            continue;
        }

        // Number literal (integer, decimal, or scientific notation)
        if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && input[i + 1] >= '0' && input[i + 1] <= '9')) {
            const start = i;
            let seenDot = false;
            while (i < len) {
                const c = input[i];
                if (c >= '0' && c <= '9') {
                    i += 1;
                } else if (c === '.' && !seenDot) {
                    seenDot = true;
                    i += 1;
                } else {
                    break;
                }
            }

            if (i < len && (input[i] === 'e' || input[i] === 'E')) {
                const expStart = i;
                i += 1;
                if (i < len && (input[i] === '+' || input[i] === '-'))
                    i += 1;
                const digitStart = i;
                while (i < len && input[i] >= '0' && input[i] <= '9')
                    i += 1;
                if (i === digitStart)
                    i = expStart; // Not valid exponent, backtrack
            }

            const rawNum = input.slice(start, i);
            const num = Number(rawNum);
            if (!Number.isFinite(num))
                throw new Error('Numeric overflow');
            tokens.push({type: 'NUMBER', value: num});
            continue;
        }

        // Identifier (function name or constant)
        if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
            const start = i;
            while (i < len && ((input[i] >= 'a' && input[i] <= 'z') || (input[i] >= 'A' && input[i] <= 'Z')))
                i += 1;
            tokens.push({type: 'IDENT', value: input.slice(start, i).toLowerCase()});
            continue;
        }

        // Operators and punctuation
        if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '^') {
            tokens.push({type: 'OP', value: ch});
            i += 1;
            continue;
        }
        if (ch === '×') {
            tokens.push({type: 'OP', value: '*'});
            i += 1;
            continue;
        }
        if (ch === '÷') {
            tokens.push({type: 'OP', value: '/'});
            i += 1;
            continue;
        }
        if (ch === '−') {
            tokens.push({type: 'OP', value: '-'});
            i += 1;
            continue;
        }
        if (ch === '(') {
            tokens.push({type: 'LPAREN', value: '('});
            i += 1;
            continue;
        }
        if (ch === ')') {
            tokens.push({type: 'RPAREN', value: ')'});
            i += 1;
            continue;
        }
        if (ch === ',') {
            tokens.push({type: 'COMMA', value: ','});
            i += 1;
            continue;
        }

        throw new Error(`Unexpected character: ${ch}`);
    }

    return tokens;
}

/**
 * Recursive-descent parser over tokenized arithmetic expressions.
 */
class ExpressionParser {
    constructor(tokens) {
        this._tokens = tokens;
        this._pos = 0;
        this._depth = 0;
    }

    _peek(offset = 0) {
        return this._tokens[this._pos + offset] ?? null;
    }

    _consume() {
        const tok = this._tokens[this._pos] ?? null;
        this._pos += 1;
        return tok;
    }

    _enterDepth() {
        this._depth += 1;
        if (this._depth > MAX_RECURSION_DEPTH)
            throw new Error('Expression nesting too deep');
    }

    _leaveDepth() {
        this._depth -= 1;
    }

    parse() {
        const result = this._parseExpr();
        if (this._pos < this._tokens.length)
            throw new Error('Unexpected trailing token');
        if (!Number.isFinite(result.value))
            throw new Error('Result is not finite');
        return result.value;
    }

    // expr -> term (('+' | '-') term)*
    _parseExpr() {
        this._enterDepth();
        try {
            let left = this._parseTerm();
            while (true) {
                const tok = this._peek();
                if (!tok || tok.type !== 'OP' || (tok.value !== '+' && tok.value !== '-'))
                    break;
                this._consume();
                const right = this._parseTerm();
                if (right.isPercent) {
                    const delta = left.value * right.value;
                    left = {
                        value: tok.value === '+' ? left.value + delta : left.value - delta,
                        isPercent: false,
                    };
                } else {
                    left = {
                        value: tok.value === '+' ? left.value + right.value : left.value - right.value,
                        isPercent: false,
                    };
                }
            }
            return left;
        } finally {
            this._leaveDepth();
        }
    }

    // term -> power (('*' | '/' | '%') power)*
    _parseTerm() {
        let left = this._parsePower();
        while (true) {
            const tok = this._peek();
            if (!tok || tok.type !== 'OP' || (tok.value !== '*' && tok.value !== '/' && tok.value !== '%'))
                break;

            // If '%' is not followed by an operand start, it was a postfix percent already handled
            this._consume();
            const right = this._parsePower();
            if (tok.value === '*') {
                left = {value: left.value * right.value, isPercent: false};
            } else if (tok.value === '/') {
                if (right.value === 0)
                    throw new Error('Division by zero');
                left = {value: left.value / right.value, isPercent: false};
            } else {
                if (right.value === 0)
                    throw new Error('Modulo by zero');
                left = {value: left.value % right.value, isPercent: false};
            }
        }
        return left;
    }

    // power -> unary ('^' power)?
    _parsePower() {
        const base = this._parseUnary();
        const tok = this._peek();
        if (tok && tok.type === 'OP' && tok.value === '^') {
            this._consume();
            const exp = this._parsePower();
            const val = Math.pow(base.value, exp.value);
            if (!Number.isFinite(val))
                throw new Error('Exponentiation overflow');
            return {value: val, isPercent: false};
        }
        return base;
    }

    // unary -> ('+' | '-') unary | postfix
    _parseUnary() {
        const tok = this._peek();
        if (tok && tok.type === 'OP' && (tok.value === '+' || tok.value === '-')) {
            this._consume();
            const operand = this._parseUnary();
            return {
                value: tok.value === '-' ? -operand.value : operand.value,
                isPercent: operand.isPercent,
            };
        }
        return this._parsePostfix();
    }

    // postfix -> primary ('%')?
    _parsePostfix() {
        const base = this._parsePrimary();
        const tok = this._peek();
        if (tok && tok.type === 'OP' && tok.value === '%') {
            // Treat '%' as postfix percentage unless the next token can start an expression (modulo)
            const next = this._peek(1);
            const looksLikeModulo = next && (
                next.type === 'NUMBER' ||
                next.type === 'IDENT' ||
                next.type === 'LPAREN'
            );
            if (!looksLikeModulo) {
                this._consume();
                return {value: base.value / 100, isPercent: true};
            }
        }
        return base;
    }

    // primary -> NUMBER | IDENT '(' argList ')' | CONST | '(' expr ')'
    _parsePrimary() {
        const tok = this._peek();
        if (!tok)
            throw new Error('Unexpected end of expression');

        if (tok.type === 'NUMBER') {
            this._consume();
            return {value: tok.value, isPercent: false};
        }

        if (tok.type === 'IDENT') {
            this._consume();
            const next = this._peek();
            if (next && next.type === 'LPAREN') {
                const spec = FUNCTIONS[tok.value];
                if (!spec)
                    throw new Error(`Unknown function: ${tok.value}`);
                this._consume(); // '('
                const args = [];
                if (this._peek()?.type !== 'RPAREN') {
                    while (true) {
                        args.push(this._parseExpr().value);
                        if (this._peek()?.type === 'COMMA') {
                            this._consume();
                            continue;
                        }
                        break;
                    }
                }
                const closing = this._consume();
                if (!closing || closing.type !== 'RPAREN')
                    throw new Error('Missing closing parenthesis');
                if (args.length < spec.minArgs || args.length > spec.maxArgs)
                    throw new Error(`Invalid argument count for ${tok.value}`);
                const val = spec.fn(args);
                if (!Number.isFinite(val))
                    throw new Error(`Function ${tok.value} returned non-finite result`);
                return {value: val, isPercent: false};
            }

            if (Object.prototype.hasOwnProperty.call(CONSTANTS, tok.value))
                return {value: CONSTANTS[tok.value], isPercent: false};

            throw new Error(`Unknown identifier: ${tok.value}`);
        }

        if (tok.type === 'LPAREN') {
            this._consume();
            const inner = this._parseExpr();
            const closing = this._consume();
            if (!closing || closing.type !== 'RPAREN')
                throw new Error('Missing closing parenthesis');
            return {value: inner.value, isPercent: false};
        }

        throw new Error(`Unexpected token: ${tok.value}`);
    }
}

/**
 * Checks whether a query string looks like an arithmetic expression worth
 * evaluating automatically (without requiring the `=` prefix).
 *
 * @param {string} input
 * @returns {boolean}
 */
export function looksLikeMathExpression(input) {
    if (typeof input !== 'string')
        return false;
    const trimmed = input.trim();
    if (!trimmed || trimmed.length > MAX_EXPRESSION_LENGTH)
        return false;

    // Must contain at least one operator, percent, or function call so plain numbers
    // or words don't trigger unsolicited calculator cards
    if (/^\d+(?:\.\d+)?$/.test(trimmed))
        return false;

    if (/^[a-z]+$/i.test(trimmed))
        return false;

    // "15% of 200" phrase form
    if (/^\s*[+-]?\d+(?:\.\d+)?\s*%\s+of\s+.+$/i.test(trimmed))
        return true;

    // Must have an arithmetic operator, percent, or function invocation
    return /[+\-*/%^×÷−(]/.test(trimmed);
}

/**
 * Evaluates a math expression safely using the recursive-descent parser.
 *
 * @param {unknown} rawExpression
 * @param {object} [options]
 * @param {boolean} [options.explicit=false] True when triggered via `=` or `calc:` prefix.
 * @returns {{
 *   ok: boolean,
 *   expression: string,
 *   value: number|null,
 *   formatted: string,
 *   error: string|null,
 * }}
 */
export function evaluateExpression(rawExpression, {explicit = false} = {}) {
    const trimmed = typeof rawExpression === 'string' ? rawExpression.trim() : '';
    if (!trimmed) {
        return {
            ok: false,
            expression: '',
            value: null,
            formatted: '',
            error: 'Empty expression',
        };
    }

    if (trimmed.length > MAX_EXPRESSION_LENGTH) {
        return {
            ok: false,
            expression: trimmed,
            value: null,
            formatted: '',
            error: 'Expression too long',
        };
    }

    if (!explicit && !looksLikeMathExpression(trimmed)) {
        return {
            ok: false,
            expression: trimmed,
            value: null,
            formatted: '',
            error: 'Not a math expression',
        };
    }

    // Rewrite "<pct>% of <expr>" cleanly into "(<pct> / 100) * (<expr>)"
    let normalized = trimmed;
    const pctOfMatch = /^([+-]?\d+(?:\.\d+)?)\s*%\s+of\s+(.+)$/i.exec(trimmed);
    if (pctOfMatch)
        normalized = `(${pctOfMatch[1]} / 100) * (${pctOfMatch[2]})`;

    try {
        const tokens = tokenize(normalized);
        if (tokens.length === 0) {
            return {
                ok: false,
                expression: trimmed,
                value: null,
                formatted: '',
                error: 'Empty expression',
            };
        }
        const parser = new ExpressionParser(tokens);
        const value = parser.parse();
        const formatted = formatCalculatorNumber(value);
        return {
            ok: true,
            expression: trimmed,
            value,
            formatted,
            error: null,
        };
    } catch (err) {
        return {
            ok: false,
            expression: trimmed,
            value: null,
            formatted: '',
            error: err?.message ?? 'Invalid expression',
        };
    }
}
