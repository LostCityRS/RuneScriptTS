import { readFileSync } from 'fs';
import { readFile } from 'fs/promises';

import { ANTLRErrorListener, BailErrorStrategy, CharStream, CommonTokenStream, DefaultErrorStrategy, ParseCancellationException, ParserRuleContext, PredictionMode } from 'antlr4ng';

import { RuneScriptLexer } from '#/antlr/RuneScriptLexer.js';
import { RuneScriptParser } from '#/antlr/RuneScriptParser.js';

import { Node } from '#/parser/ast/Node.js';
import { ScriptFile } from '#/parser/ast/ScriptFile.js';
import { Script } from '#/parser/ast/Scripts.js';

import { AstBuilder } from '#/parser/parser/AstBuilder.js';
import { StringCharStream } from '#/parser/parser/StringCharStream.js';

export class ScriptParser {
    public static createScriptFile(inputPath: string, errorListener?: ANTLRErrorListener): ScriptFile | null {
        const source = readFileSync(inputPath, 'utf8');
        const stream = StringCharStream.fromString(source);
        stream.name = inputPath;
        return this.invokeParser(stream, parser => parser.scriptFile(), errorListener) as ScriptFile | null;
    }

    public static async createScriptFileAsync(inputPath: string, errorListener?: ANTLRErrorListener): Promise<ScriptFile | null> {
        const source = await readFile(inputPath, 'utf8');
        const stream = StringCharStream.fromString(source);
        stream.name = inputPath;
        return this.invokeParser(stream, parser => parser.scriptFile(), errorListener) as ScriptFile | null;
    }

    public static createScriptFileFromString(scriptFile: string, errorListener?: ANTLRErrorListener): ScriptFile | null {
        const stream = StringCharStream.fromString(scriptFile);
        stream.name = '<source>';
        return this.invokeParser(stream, parser => parser.scriptFile(), errorListener) as ScriptFile | null;
    }

    public static createScript(script: string, errorListener?: ANTLRErrorListener): Script | null {
        const stream = StringCharStream.fromString(script);
        stream.name = '<source>';
        return this.invokeParser(stream, parser => parser.script(), errorListener) as Script | null;
    }

    public static invokeParser(stream: CharStream, entry: (parser: RuneScriptParser) => ParserRuleContext, errorListener?: ANTLRErrorListener, lineOffset = 0, columnOffset = 0): Node | null {
        const lexer = new RuneScriptLexer(stream);
        const tokens = new CommonTokenStream(lexer);
        const parser = new RuneScriptParser(tokens);

        // Lexer errors are always real, but SLL parser errors may only mean LL is required
        if (errorListener) {
            lexer.removeErrorListeners();
            lexer.addErrorListener(errorListener);
        }

        const parserErrorListeners = errorListener ? [errorListener] : parser.getErrorListeners();
        parser.removeErrorListeners();
        parser.interpreter.predictionMode = PredictionMode.SLL;
        parser.errorHandler = new BailErrorStrategy();

        let tree: ParserRuleContext;
        try {
            tree = entry(parser);
        } catch (error) {
            if (!(error instanceof ParseCancellationException)) {
                throw error;
            }

            tokens.seek(0);
            parser.reset(false);
            parser.interpreter.predictionMode = PredictionMode.LL;
            parser.errorHandler = new DefaultErrorStrategy();
            for (const listener of parserErrorListeners) {
                parser.addErrorListener(listener);
            }
            tree = entry(parser);
        }

        // If there were any errors detected, return null for the whole node
        if (parser.numberOfSyntaxErrors > 0) {
            return null;
        }

        return new AstBuilder(stream.getSourceName(), lineOffset, columnOffset).visit(tree);
    }
}
