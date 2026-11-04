/**
 * Adapted from LostCityRS/RuneScriptLanguage@d965f1e.
 * Copyright (c) 2023-2026 Lost City. MIT: LICENSE.RuneScriptLanguage.
 * The parser keeps upstream's inclusive token ends. LSP ranges convert at the index boundary.
 */
import { Trie } from './trie.js';

export interface ParsedWord {
    /** The actual string value of the word */
    value: string;
    /** The start index of the word (int) */
    start: number;
    /** The end index of the word (int) */
    end: number;
    /** The index of this word on its line (int), as in of all the words on a line which index is this word */
    index: number;
    /** Whether or not the word is inside a string */
    inString: boolean;
    /** Whether or not the word is inside interpolated code (code inside a string) */
    inInterpolation: boolean;
    /** The depth of parenthesis the word is in */
    parenDepth: number;
    /** The depth of braces (curly brackets) the word is in */
    braceDepth: number;
    /** The call name of the function this word is in, if any */
    callName?: string;
    /** The word index of the call name word */
    callNameIndex?: number;
    /** The param index this word is in inside a call function */
    paramIndex?: number;
    /** The config key name for config value words */
    configKey?: string;
}

/** Definition of a parsed operator token */
export interface OperatorToken {
    /** The operator text */
    token: string;
    /** The character index where the operator starts */
    index: number;
    /** The parenthesis depth at this operator */
    parenDepth: number;
}

type Range = { start: number; end: number };

type ParserState = {
    fileKey: string | undefined;
    isConfig: boolean;
    inBlockComment: boolean;
    inString: boolean;
    inInterpolationString: boolean;
    interpDepth: number;
    parenDepth: number;
    braceDepth: number;
    callStack: string[];
    callIndexStack: number[];
    paramIndexStack: number[];
    interpParenDepthStack: number[];
};

type LineParseStateResult = {
    words: ParsedWord[];
    operators: OperatorToken[];
    stringRanges: Range[];
    interpRanges: Range[];
    blockCommentRanges: Range[];
    nextState: ParserState;
};

function getDefaultState(fileKey?: string, isConfig = false): ParserState {
    return {
        fileKey,
        isConfig,
        inBlockComment: false,
        inString: false,
        inInterpolationString: false,
        interpDepth: 0,
        parenDepth: 0,
        braceDepth: 0,
        callStack: [],
        callIndexStack: [],
        paramIndexStack: [],
        interpParenDepthStack: []
    };
}

/** File-local parser state, rather than the extension's process-global active editor cache. */
export function tokenize(text: string, isConfig = false): { lines: string[]; words: Map<number, ParsedWord[]> } {
    const lines = text.split(/\r?\n/);
    const words = new Map<number, ParsedWord[]>();
    const exceptions = new Trie();
    for (const line of lines) {
        for (const match of line.matchAll(/\[([^\]]+)\]/g)) {
            const name = match[1].split(',').at(-1)!.trim();
            if (!/^(?:\.\w+|\w+:\w+|\w+)$/.test(name)) {
                exceptions.insert(name);
            }
        }
    }
    let state = getDefaultState(undefined, isConfig);
    for (let line = 0; line < lines.length; line++) {
        const parsed = parseLineWithState(lines[line], line, state, exceptions);
        words.set(line, parsed.words);
        state = parsed.nextState;
    }
    return { lines, words };
}

function parseLineWithState(lineText: string, _lineNum: number, startState: ParserState, exceptions: Trie): LineParseStateResult {
    if (lineText.startsWith('text=') || lineText.startsWith('activetext=')) {
        return { words: [], operators: [], stringRanges: [], interpRanges: [], blockCommentRanges: [], nextState: cloneParserState(startState) };
    }
    const words: ParsedWord[] = [];
    const operators: OperatorToken[] = [];
    const stringRanges: Range[] = [];
    const interpRanges: Range[] = [];
    const blockCommentRanges: Range[] = [];
    const nextState = cloneParserState(startState);

    let parenDepth = nextState.parenDepth;
    let braceDepth = nextState.braceDepth;
    const callStack = nextState.callStack;
    const callIndexStack = nextState.callIndexStack;
    const paramIndexStack = nextState.paramIndexStack;
    const interpParenDepthStack = nextState.interpParenDepthStack;
    let lastWordValue: string | undefined;
    let lastWordIndex: number | undefined;
    let wordStart = -1;
    let wordHasColon = false;
    let wordParenDepth = 0;
    let wordBraceDepth = 0;
    let wordInInterpolation = false;
    let wordCallName: string | undefined;
    let wordCallNameIndex: number | undefined;
    let wordParamIndex: number | undefined;
    let wordConfigKey: string | undefined;
    let configKeyValue: string | undefined;
    let configKeyIndex: number | undefined;
    let configParamIndex = 0;
    let inConfigValue = false;

    let stringStart: number | undefined = nextState.inString ? 0 : undefined;
    let stringWordStart: number | undefined;
    let stringWordCallName: string | undefined;
    let stringWordCallNameIndex: number | undefined;
    let stringWordParamIndex: number | undefined;
    let stringHadInterpolation = false;
    const interpStartStack: number[] = [];
    let blockStart: number | undefined = nextState.inBlockComment ? 0 : undefined;

    const finalizeWord = (endIndex: number) => {
        if (wordStart < 0 || endIndex < wordStart) {
            wordStart = -1;
            wordHasColon = false;
            wordCallName = undefined;
            wordCallNameIndex = undefined;
            wordParamIndex = undefined;
            return;
        }
        const value = lineText.slice(wordStart, endIndex + 1);
        const index = words.length;
        words.push({
            value,
            start: wordStart,
            end: endIndex,
            index,
            inString: false,
            inInterpolation: wordInInterpolation,
            parenDepth: wordParenDepth,
            braceDepth: wordBraceDepth,
            callName: wordCallName,
            callNameIndex: wordCallNameIndex,
            paramIndex: wordParamIndex,
            configKey: wordConfigKey
        });
        lastWordValue = value;
        lastWordIndex = index;
        wordStart = -1;
        wordHasColon = false;
        wordCallName = undefined;
        wordCallNameIndex = undefined;
        wordParamIndex = undefined;
        wordConfigKey = undefined;
    };

    const isWordChar = (ch: string) => /[A-Za-z0-9_+\-.]/.test(ch);
    const canStartWord = (ch: string, next: string) => /[A-Za-z0-9_]/.test(ch) || ((ch === '.' || ch === '+') && /[A-Za-z0-9_]/.test(next));
    const addOperator = (op: string, index: number) => {
        operators.push({ token: op, index, parenDepth });
    };

    for (let i = 0; i < lineText.length; i++) {
        const ch = lineText[i]!;
        const next = lineText[i + 1] ?? '';

        if (nextState.inBlockComment) {
            if (ch === '*' && next === '/') {
                const end = i + 1;
                blockCommentRanges.push({ start: blockStart ?? 0, end });
                blockStart = undefined;
                nextState.inBlockComment = false;
                i++;
            }
            continue;
        }

        if (!nextState.inString && ch === '/' && next === '/') {
            finalizeWord(i - 1);
            break;
        }

        if (!nextState.inString && ch === '/' && next === '*') {
            finalizeWord(i - 1);
            nextState.inBlockComment = true;
            blockStart = i;
            i++;
            continue;
        }

        if (nextState.inString && nextState.interpDepth > 0 && ch === '"') {
            nextState.inInterpolationString = !nextState.inInterpolationString;
            if (nextState.inInterpolationString) {
                stringStart = i;
            } else if (stringStart !== undefined) {
                stringRanges.push({ start: stringStart, end: i });
                stringStart = undefined;
            }
            continue;
        }

        if (!nextState.inInterpolationString && ch === '"') {
            finalizeWord(i - 1);
            if (nextState.inString) {
                if (stringStart !== undefined) {
                    stringRanges.push({ start: stringStart, end: i });
                    stringStart = undefined;
                }
                if (!startState.isConfig && stringWordStart !== undefined && !stringHadInterpolation) {
                    const contentStart = stringWordStart;
                    const contentEnd = i - 1;
                    if (contentEnd >= contentStart) {
                        const value = lineText.slice(contentStart, i);
                        const index = words.length;
                        words.push({
                            value,
                            start: contentStart,
                            end: contentEnd,
                            index,
                            inString: true,
                            inInterpolation: false,
                            parenDepth,
                            braceDepth,
                            callName: stringWordCallName,
                            callNameIndex: stringWordCallNameIndex,
                            paramIndex: stringWordParamIndex,
                            configKey: undefined
                        });
                    }
                }
                nextState.inString = false;
                stringWordStart = undefined;
                stringWordCallName = undefined;
                stringWordCallNameIndex = undefined;
                stringWordParamIndex = undefined;
                stringHadInterpolation = false;
            } else {
                nextState.inString = true;
                stringStart = i;
                if (!startState.isConfig) {
                    stringWordStart = i + 1;
                    stringHadInterpolation = false;
                    if (parenDepth > 0) {
                        stringWordCallName = callStack[callStack.length - 1];
                        stringWordCallNameIndex = callIndexStack[callIndexStack.length - 1];
                        stringWordParamIndex = paramIndexStack[paramIndexStack.length - 1];
                    } else {
                        stringWordCallName = undefined;
                        stringWordCallNameIndex = undefined;
                        stringWordParamIndex = undefined;
                    }
                }
            }
            continue;
        }

        if (nextState.inString && !nextState.inInterpolationString && ch === '<') {
            finalizeWord(i - 1);
            if (!startState.isConfig) stringHadInterpolation = true;
            interpStartStack.push(i);
            nextState.interpDepth++;
            interpParenDepthStack.push(parenDepth);
            continue;
        }
        if (nextState.inString && !nextState.inInterpolationString && nextState.interpDepth > 0 && ch === '>') {
            finalizeWord(i - 1);
            const interpStart = interpStartStack.pop();
            if (interpStart !== undefined) interpRanges.push({ start: interpStart, end: i });
            nextState.interpDepth = Math.max(0, nextState.interpDepth - 1);
            interpParenDepthStack.pop();
            continue;
        }

        const inInterpolationCode = nextState.interpDepth > 0 && !nextState.inInterpolationString;
        const inCode = !nextState.inString || inInterpolationCode;
        if (!inCode) {
            continue;
        }

        if (ch === '{') {
            finalizeWord(i - 1);
            braceDepth++;
            continue;
        }
        if (ch === '}') {
            finalizeWord(i - 1);
            braceDepth = Math.max(0, braceDepth - 1);
            continue;
        }

        if (!startState.isConfig && (ch === '<' || ch === '>')) {
            if (next === '=') {
                finalizeWord(i - 1);
                addOperator(ch + next, i);
                i++;
                continue;
            }
            finalizeWord(i - 1);
            addOperator(ch, i);
            continue;
        }
        if (!startState.isConfig && ch === '=') {
            if (next === '=') {
                i++;
                continue;
            }
            finalizeWord(i - 1);
            addOperator(ch, i);
            continue;
        }
        if (!startState.isConfig && ch === '!') {
            if (next === '=') {
                i++;
                continue;
            }
            finalizeWord(i - 1);
            addOperator(ch, i);
            continue;
        }
        if (!startState.isConfig && ch === '&') {
            if (next === '&') {
                i++;
                continue;
            }
            finalizeWord(i - 1);
            addOperator(ch, i);
            continue;
        }
        if (!startState.isConfig && ch === '|') {
            if (next === '|') {
                i++;
                continue;
            }
            finalizeWord(i - 1);
            addOperator(ch, i);
            continue;
        }

        if (wordStart < 0) {
            const exceptionLength = exceptions.matchLongest(lineText, i);
            if (exceptionLength > 0) {
                wordStart = i;
                wordParenDepth = parenDepth;
                wordBraceDepth = braceDepth;
                wordInInterpolation = nextState.interpDepth > 0;
                if (startState.isConfig && inConfigValue) {
                    wordConfigKey = configKeyValue;
                    wordCallNameIndex = configKeyIndex;
                    wordParamIndex = configParamIndex;
                } else {
                    wordCallName = parenDepth > 0 ? callStack[callStack.length - 1] : undefined;
                    wordParamIndex = parenDepth > 0 ? paramIndexStack[paramIndexStack.length - 1] : undefined;
                }
                finalizeWord(i + exceptionLength - 1);
                i += exceptionLength - 1;
                continue;
            }
        }

        if (startState.isConfig && ch === '=' && !nextState.inString && !nextState.inInterpolationString) {
            finalizeWord(i - 1);
            configKeyValue = lastWordValue;
            configKeyIndex = lastWordIndex;
            configParamIndex = 0;
            inConfigValue = true;
            continue;
        }
        if (startState.isConfig && inConfigValue && ch === ',' && !nextState.inString && !nextState.inInterpolationString) {
            finalizeWord(i - 1);
            configParamIndex++;
            continue;
        }

        if (ch === '(') {
            finalizeWord(i - 1);
            if (lastWordValue) {
                callStack.push(lastWordValue);
                if (lastWordIndex !== undefined) {
                    callIndexStack.push(lastWordIndex);
                } else {
                    callIndexStack.push(-1);
                }
            }
            parenDepth++;
            paramIndexStack.push(0);
            continue;
        }
        if (ch === ')') {
            finalizeWord(i - 1);
            parenDepth = Math.max(0, parenDepth - 1);
            callStack.pop();
            callIndexStack.pop();
            paramIndexStack.pop();
            continue;
        }
        if (ch === ',' && parenDepth > 0) {
            if (nextState.inString && inInterpolationCode) {
                const interpParenDepth = interpParenDepthStack[interpParenDepthStack.length - 1] ?? parenDepth;
                if (parenDepth <= interpParenDepth) {
                    finalizeWord(i - 1);
                    continue;
                }
            } else if (nextState.inString && !inInterpolationCode) {
                continue;
            }
            finalizeWord(i - 1);
            const current = paramIndexStack[paramIndexStack.length - 1] ?? 0;
            paramIndexStack[paramIndexStack.length - 1] = current + 1;
            continue;
        }

        if (wordStart < 0) {
            if (canStartWord(ch, next)) {
                wordStart = i;
                wordParenDepth = parenDepth;
                wordBraceDepth = braceDepth;
                wordInInterpolation = nextState.interpDepth > 0;
                if (startState.isConfig && inConfigValue) {
                    wordConfigKey = configKeyValue;
                    wordCallNameIndex = configKeyIndex;
                    wordParamIndex = configParamIndex;
                } else {
                    wordCallName = parenDepth > 0 ? callStack[callStack.length - 1] : undefined;
                    wordCallNameIndex = parenDepth > 0 ? callIndexStack[callIndexStack.length - 1] : undefined;
                    wordParamIndex = parenDepth > 0 ? paramIndexStack[paramIndexStack.length - 1] : undefined;
                }
            }
            continue;
        }

        if (isWordChar(ch)) {
            continue;
        }
        if (ch === ':' && !wordHasColon && /[A-Za-z0-9_]/.test(next)) {
            wordHasColon = true;
            continue;
        }

        finalizeWord(i - 1);
    }

    finalizeWord(lineText.length - 1);

    if (nextState.inString && stringStart !== undefined && lineText.length > 0) {
        stringRanges.push({ start: stringStart, end: lineText.length - 1 });
    }
    if (nextState.inBlockComment && blockStart !== undefined && lineText.length > 0) {
        blockCommentRanges.push({ start: blockStart, end: lineText.length - 1 });
    }

    nextState.parenDepth = parenDepth;
    nextState.braceDepth = braceDepth;
    return { words, operators, stringRanges, interpRanges, blockCommentRanges, nextState };
}

function cloneParserState(state: ParserState): ParserState {
    return {
        fileKey: state.fileKey,
        isConfig: state.isConfig,
        inBlockComment: state.inBlockComment,
        inString: state.inString,
        inInterpolationString: state.inInterpolationString,
        interpDepth: state.interpDepth,
        parenDepth: state.parenDepth,
        braceDepth: state.braceDepth,
        callStack: [...state.callStack],
        callIndexStack: [...state.callIndexStack],
        paramIndexStack: [...state.paramIndexStack],
        interpParenDepthStack: [...state.interpParenDepthStack]
    };
}
