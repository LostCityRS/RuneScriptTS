import fs from 'fs';
import path from 'path';

import { CachedDiagnostic, CachedFile, CompileCache } from '#/compiler/CompileCache.js';
import { ParserErrorListener } from '#/compiler/ParserErrorListener.js';

import { CodeGenerator } from '#/compiler/codegen/CodeGenerator.js';

import { RuneScript } from '#/compiler/codegen/script/RuneScript.js';

import { PointerChecker, PointerSummary } from '#/compiler/codegen/script/config/PointerChecker.js';

import { SymbolLoader } from '#/compiler/configuration/SymbolLoader.js';

import { DynamicCommandHandler } from '#/compiler/configuration/command/DynamicCommandHandler.js';

import { Diagnostic } from '#/compiler/diagnostics/Diagnostic.js';
import { Diagnostics } from '#/compiler/diagnostics/Diagnostics.js';
import { BaseDiagnosticsHandler, DiagnosticsHandler } from '#/compiler/diagnostics/DiagnosticsHandler.js';

import { PointerHolder } from '#/compiler/pointer/PointerHolder.js';

import { MacroExpansionSpan, MacroProcessor, MacroRegistry } from '#/compiler/preprocess/MacroProcessor.js';

import { StrictFeatureLevel } from '#/compiler/StrictFeatureLevel.js';

import { ScriptRegistration } from '#/compiler/semantics/ScriptRegistration.js';
import { TypeChecking } from '#/compiler/semantics/TypeChecking.js';

import { ScriptSymbol, ServerScriptSymbol } from '#/compiler/symbol/ScriptSymbol.js';
import { SymbolTable } from '#/compiler/symbol/SymbolTable.js';
import { SymbolType } from '#/compiler/symbol/SymbolType.js';

import { CommandTrigger } from '#/compiler/trigger/CommandTrigger.js';
import { TriggerManager } from '#/compiler/trigger/TriggerManager.js';

import { MetaType } from '#/compiler/type/MetaType.js';
import { PrimitiveType } from '#/compiler/type/PrimitiveType.js';
import { TupleType } from '#/compiler/type/TupleType.js';
import { TypeManager } from '#/compiler/type/TypeManager.js';

import { ScriptOutput, ScriptWriter } from '#/compiler/writer/ScriptWriter.js';

import { ScriptFile } from '#/parser/ast/ScriptFile.js';

import { ScriptParser } from '#/parser/parser/ScriptParser.js';
import { StringCharStream } from '#/parser/parser/StringCharStream.js';

type CompileUnit = {
    file: string;
    source: string;
    hash: string;
    cached: CachedFile | null;
    node: ScriptFile | null;
    scripts: RuneScript[];
    symbols: Map<number, ScriptSymbol>;
    lookups: Set<string>;
    typeWarnings: readonly CachedDiagnostic[];
    codegenWarnings: readonly CachedDiagnostic[];
    outputs: (ScriptOutput | null)[];
};

type Macros = {
    registry: MacroRegistry;
    expansions: Map<string, MacroExpansionSpan[]>;
    diagnostics: Diagnostics;
};

/**
 * An entry point for compiling scripts.
 */
export class ScriptCompiler {
    /**
     * Log directly to console for now.
     */
    private readonly logger = console;

    /**
     * The paths that contain the source code.
     */
    private readonly sourcePaths: readonly string[];

    /**
     * The paths that contain source code that is (mostly) excluded.
     */
    private readonly excludePaths: readonly string[];

    /**
     * The root table that contains all global symbols.
     */
    private readonly rootTable = new SymbolTable();

    /**
     * A list of [SymbolLoader]s called before attempting compilation.
     */
    private readonly symbolLoaders: SymbolLoader[] = [];

    /**
     * A mapping of command names to their handler implementation.
     */
    private readonly dynamicCommandHandlers = new Map<string, DynamicCommandHandler>();

    /**
     * The [TypeManager] for the compiler that is used for registering and looking up types.
     */
    public readonly types: TypeManager = new TypeManager();

    /**
     * The [TriggerManager] for the compiler that is used for registering and looking up script triggers.
     */
    public readonly triggers: TriggerManager = new TriggerManager();

    public static readonly DEFAULT_DIAGNOSTICS_HANDLER: DiagnosticsHandler = new BaseDiagnosticsHandler();

    /**
     * Called after every step with all diagnostics that were collected during it.
     */
    public diagnosticsHandler: DiagnosticsHandler = ScriptCompiler.DEFAULT_DIAGNOSTICS_HANDLER;

    protected features: StrictFeatureLevel;

    public cache: CompileCache | null = null;

    constructor(
        sourcePaths: string[],
        excludePaths: string[],
        private readonly scriptWriter: ScriptWriter,
        protected readonly commandPointers: Map<string, PointerHolder>,
        features: StrictFeatureLevel = {}
    ) {
        this.features = features;

        // Normalize paths.
        this.sourcePaths = sourcePaths.map(p => this.normalizePath(p));
        this.excludePaths = excludePaths.map(p => this.normalizePath(p));

        // Register core types.
        this.types.registerAll(PrimitiveType);
        this.types.register(MetaType.Any);
        this.types.register('type', MetaType.Any);

        this.setupDefaultTypeCheckers();

        // Register the command trigger.
        this.triggers.registerTrigger(CommandTrigger);
    }

    /**
     * Adds the core type checkers that the compiler depends on.
     */
    private setupDefaultTypeCheckers(): void {
        // Allow anything to be assigned to any (top type).
        this.types.addTypeChecker((left, _) => left === MetaType.Any);

        // Allow nothing to be assigned to any (bottom type).
        // this.types.addTypeChecker((_, right) => right === MetaType.Nothing);

        // Allow anything to be assigned to error to prevent error propagation.
        this.types.addTypeChecker((left, right) => left === MetaType.Error || right === MetaType.Error);

        // Basic checker where both types are equal.
        this.types.addTypeChecker((left, right) => left === right);

        // Checker for [MetaData.Script] that compares parameter and return types.
        this.types.addTypeChecker(
            (left, right) => left instanceof MetaType.Script && right instanceof MetaType.Script && left.trigger === right.trigger && this.types.check(left.parameterType, right.parameterType) && this.types.check(left.returnType, right.returnType)
        );

        // Checker for [MetaType.Hook] that compares the trigger list type.
        this.types.addTypeChecker((left, right) => left instanceof MetaType.Hook && right instanceof MetaType.Hook && this.types.check(left.transmitListType, right.transmitListType));

        // Checker for [WrappedType] that compares the inner types.
        // Check for 'inner' property since WrappedType is implemented, not extended
        this.types.addTypeChecker((left, right) => {
            const leftHasInner = 'inner' in left && left.inner != null;
            const rightHasInner = 'inner' in right && right.inner != null;

            if (!leftHasInner || !rightHasInner) {
                return false;
            }

            if (left.constructor.name !== right.constructor.name) {
                return false;
            }

            // Type assertion: we've verified left.inner and right.inner exist
            return this.types.check((left as any).inner, (right as any).inner);
        });

        // Checker for [TupleType] that compares all children.
        this.types.addTypeChecker((left, right) => {
            if (!(left instanceof TupleType) || !(right instanceof TupleType)) {
                return false;
            }
            if (left.children.length !== right.children.length) {
                return false;
            }
            for (let i = 0; i < left.children.length; i++) {
                if (!this.types.check(left.children[i], right.children[i])) {
                    return false;
                }
            }
            return true;
        });

        // Fallback checker: compare types by their string representation.
        // This handles cases where dynamically created types have the same structure
        // but are different instances (e.g., TupleTypes created in different contexts).
        this.types.addTypeChecker((left, right) => {
            return left.representation === right.representation;
        });
    }

    /**
     * Adds [loader] to the list of symbol loaders to run pre-compilation. This
     * can be used to load external symbols outside of scripts.
     */
    public addSymbolLoader(loader: SymbolLoader): void {
        this.symbolLoaders.push(loader);
    }

    /**
     * Adds a [DynamicCommandHandler] to the compiler with the given [name].
     * See [DynamicCommandHandler] for information on implementation.
     *
     * If a handler was registered for the [name] already an error is thrown.
     */
    public addDynamicCommandHandler(name: string, handler: DynamicCommandHandler): void {
        if (this.dynamicCommandHandlers.has(name)) {
            throw new Error(`A dynamic command handler with the name of '${name}' already exists.`);
        }

        this.dynamicCommandHandlers.set(name, handler);
    }

    /**
     * Runs the compiler by loading external symbols then actual
     * running the compile process.
     */
    public run(ext: string): void {
        this.loadSymbols();
        this.compile(ext);
        if ('close' in this.scriptWriter) {
            (this.scriptWriter as any).close();
        }
    }

    /**
     * Calls all [SymbolLoader]s added to the compiler.
     */
    private loadSymbols(): void {
        for (const symbolLoader of this.symbolLoaders) {
            symbolLoader.load(this.rootTable, this);
        }
    }

    /**
     * Initializes the actual compile pipeline.
     */
    private compile(ext: string): void {
        const filesBySourcePath = this.sourcePaths.map(sourcePath => this.walkTopDown(sourcePath));

        let macroHash = '';
        if (this.cache && this.features.macros !== false) {
            const macroFiles = filesBySourcePath.flat().filter(file => file.endsWith('.macro'));
            macroHash = CompileCache.hash(JSON.stringify(macroFiles.map(file => [file, fs.readFileSync(file, 'utf8')])));
        }

        const units: CompileUnit[] = [];
        for (const files of filesBySourcePath) {
            for (const file of files) {
                if (file.endsWith(`.${ext}`)) {
                    const source = fs.readFileSync(file, 'utf8');
                    const hash = this.cache ? CompileCache.hash(macroHash + source) : '';
                    const entry = this.cache?.files.get(file);
                    units.push({ file, source, hash, cached: entry?.hash === hash ? entry : null, node: null, scripts: [], symbols: new Map(), lookups: new Set(), typeWarnings: [], codegenWarnings: [], outputs: [] });
                }
            }
        }

        // 1) Parse all changed files.
        const macros = this.parseMacros(filesBySourcePath);
        if (
            !this.parse(
                units.filter(unit => !unit.cached),
                macros
            )
        ) {
            return;
        }

        // 2) Register all scripts.
        const diagnostics = new Diagnostics();
        const invalid: CompileUnit[] = [];
        for (const unit of units) {
            if (!unit.cached) {
                this.register(unit, diagnostics);
            } else if (!this.registerCached(unit)) {
                invalid.push(unit);
            }
        }
        this.registerSecondaryCommands();

        // 3) Compile all changed files and anything that looks up a symbol they changed.
        const symbols = this.cache?.changedSymbols(this.rootTable);
        if (symbols?.size) {
            invalid.push(...units.filter(unit => unit.cached && !invalid.includes(unit) && unit.cached.lookups.some(name => symbols.has(name))));
        }
        this.parse(invalid, macros);
        for (const unit of invalid) {
            unit.cached = null;
            this.register(unit, diagnostics);
        }
        this.analyze(units, diagnostics);
        this.diagnosticsHandler.handleTypeChecking?.(diagnostics);
        if (diagnostics.hasErrors()) {
            return;
        }

        const codegenDiagnostics = new Diagnostics();
        this.codegen(units, codegenDiagnostics);
        this.diagnosticsHandler.handleCodeGeneration?.(codegenDiagnostics);
        if (codegenDiagnostics.hasErrors()) {
            return;
        }

        if (this.commandPointers.size < 1) {
            // Early return if there is no pointer information for any command.
            return;
        }

        // 4) Check pointers, compiling any files where the pointers of a called script changed.
        let pointerChecker: PointerChecker;
        while (true) {
            const pointerDiagnostics = new Diagnostics();
            const cached = new Map<ScriptSymbol, PointerSummary>();
            for (const unit of units) {
                unit.cached?.scripts.forEach((script, i) => {
                    if (script.pointers) {
                        cached.set(unit.symbols.get(i)!, script.pointers);
                    }
                });
            }
            const order = units.flatMap<RuneScript | ScriptSymbol>(unit => (unit.cached ? [...unit.symbols.values()].filter(symbol => cached.has(symbol)) : unit.scripts));
            pointerChecker = this.createPointerChecker(
                pointerDiagnostics,
                order.filter(script => script instanceof RuneScript),
                cached,
                order
            );
            pointerChecker.run();

            const stale = units.filter(unit => unit.cached && ((pointerChecker.failed && pointerChecker.stale.size === 0) || [...unit.symbols.values()].some(symbol => pointerChecker.stale.has(symbol))));
            if (stale.length === 0) {
                this.diagnosticsHandler.handlePointerChecking?.(pointerDiagnostics);
                if (pointerDiagnostics.hasErrors()) {
                    return;
                }
                break;
            }

            const ignored = new Diagnostics();
            this.parse(stale, macros);
            for (const unit of stale) {
                unit.cached = null;
                this.register(unit, ignored);
            }
            this.analyze(stale, ignored);
            this.codegen(stale, ignored);
        }

        const recompiled = units.filter(unit => !unit.cached);
        const pointers = new Map<RuneScript, PointerSummary>();
        for (const unit of recompiled) {
            if (this.cache) {
                for (const script of unit.scripts) {
                    pointers.set(script, pointerChecker.summarize(script));
                    if (script.subjectReference) {
                        unit.lookups.add(script.subjectReference.name.split(':', 1)[0]);
                    }
                }
            }
            this.optimize(unit.scripts);
        }

        // 5) Write scripts
        this.write(units);

        if (this.cache && (recompiled.length > 0 || units.length !== this.cache.files.size)) {
            this.saveCache(units, pointers, macros);
        }
    }

    private saveCache(units: CompileUnit[], pointers: Map<RuneScript, PointerSummary>, macros: Macros): void {
        const files = new Map<string, CachedFile>();
        for (const unit of units) {
            if (unit.cached) {
                files.set(unit.file, unit.cached);
                continue;
            }

            if (unit.typeWarnings.length + unit.codegenWarnings.length > 0 && macros.expansions.get(path.resolve(unit.file))?.length) {
                continue;
            }

            files.set(unit.file, {
                hash: unit.hash,
                lookups: [...unit.lookups],
                typeWarnings: unit.typeWarnings,
                codegenWarnings: unit.codegenWarnings,
                scripts: unit.node!.scripts.map(node => {
                    const index = unit.scripts.findIndex(script => script.symbol === node.symbol);
                    return {
                        trigger: node.triggerType.identifier,
                        name: node.nameString,
                        parameters: node.parameters?.map(parameter => parameter.typeToken.text) ?? [],
                        returns: node.returnTokens?.map(token => token.text) ?? [],
                        pointers: pointers.get(unit.scripts[index]) ?? null,
                        output: unit.outputs[index] ?? null
                    };
                })
            });
        }
        this.cache!.save(this.rootTable, files);
    }

    private parseMacros(filesBySourcePath: string[][]): Macros {
        const macros: Macros = { registry: new MacroRegistry(), expansions: new Map(), diagnostics: new Diagnostics() };
        if (this.features.macros !== false) {
            this.attachMacroLookup(macros.expansions, macros.registry);

            for (const files of filesBySourcePath) {
                for (const file of files) {
                    if (file.endsWith('.macro')) {
                        MacroProcessor.parseMacroFile(file, macros.registry, macros.diagnostics);
                    }
                }
            }
        }
        return macros;
    }

    /**
     * Parses all [units] and stores the AST nodes.
     */
    private parse(units: CompileUnit[], macros: Macros): boolean {
        const diagnostics = macros.diagnostics;
        for (const unit of units) {
            const errorListener = new ParserErrorListener(unit.file, diagnostics);
            let source = unit.source;

            if (this.features.macros !== false) {
                // macros enabled: need to expand them
                const expanded = MacroProcessor.expandSourceWithMap(source, macros.registry, diagnostics, unit.file);
                macros.expansions.set(path.resolve(unit.file), expanded.spans);
                source = expanded.text;
            }

            const stream = StringCharStream.fromString(source);
            stream.name = unit.file;
            unit.node = ScriptParser.invokeParser(stream, parser => parser.scriptFile(), errorListener) as ScriptFile | null;
        }
        this.diagnosticsHandler.handleParse?.(diagnostics);

        return !diagnostics.hasErrors();
    }

    /**
     * Adds all scripts in a file to the symbol table for lookup in the next phase.
     */
    private register(unit: CompileUnit, diagnostics: Diagnostics): void {
        const existing = new Map(Array.from(unit.symbols.values(), symbol => [`[${symbol.trigger.identifier},${symbol.name}]`, symbol]));
        this.rootTable.lookups = unit.lookups;
        unit.node?.accept(new ScriptRegistration(this.types, this.triggers, this.rootTable, diagnostics, this.features, existing));
        this.rootTable.lookups = null;
    }

    private registerCached(unit: CompileUnit): boolean {
        const toType = (types: string[]) => TupleType.fromList(types.map(type => this.types.find(type, true)));
        let valid = true;
        unit.cached!.scripts.forEach((script, i) => {
            const trigger = this.triggers.findOrNull(script.trigger)!;
            const returns = script.returns.length > 0 || trigger.allowReturns ? toType(script.returns) : MetaType.Nothing;
            const symbol = new ServerScriptSymbol(trigger, script.name, toType(script.parameters), returns);
            if (this.rootTable.insert(SymbolType.serverScript(trigger), symbol)) {
                unit.symbols.set(i, symbol);
            } else {
                valid = false;
            }
        });
        return valid;
    }

    /**
     * Runs all changed [units] through the semantic analysis pipeline.
     */
    private analyze(units: CompileUnit[], diagnostics: Diagnostics): void {
        const typeChecking = new TypeChecking(this.types, this.triggers, this.rootTable, this.dynamicCommandHandlers, diagnostics, this.features);
        for (const unit of units) {
            if (unit.cached) {
                this.reportCached(unit.cached.typeWarnings, diagnostics);
                continue;
            }

            this.rootTable.lookups = unit.lookups;
            const start = diagnostics.diagnostics.length;
            unit.node?.accept(typeChecking);
            unit.typeWarnings = diagnostics.diagnostics.slice(start);
        }
        this.rootTable.lookups = null;
    }

    private registerSecondaryCommands(): void {
        if (this.commandPointers.size < 1) {
            return;
        }

        const commandType = SymbolType.serverScript(CommandTrigger);
        for (const name of this.commandPointers.keys()) {
            if (!name.startsWith('.')) {
                continue;
            }

            const baseName = name.substring(1);
            if (!baseName) {
                continue;
            }

            const baseSymbol = this.rootTable.find(commandType, baseName);
            if (!baseSymbol || !(baseSymbol instanceof ScriptSymbol)) {
                continue;
            }

            if (this.rootTable.find(commandType, name)) {
                continue;
            }

            const alias = new ServerScriptSymbol(CommandTrigger, name, baseSymbol.parameters, baseSymbol.returns);
            this.rootTable.insert(commandType, alias);
        }
    }

    /**
     * Runs all changed [units] through the code generator.
     */
    private codegen(units: CompileUnit[], diagnostics: Diagnostics): void {
        for (const unit of units) {
            if (unit.cached) {
                this.reportCached(unit.cached.codegenWarnings, diagnostics);
                continue;
            }
            if (!unit.node) {
                continue;
            }

            this.rootTable.lookups = unit.lookups;
            const codeGen = new CodeGenerator(this.rootTable, this.dynamicCommandHandlers, diagnostics);
            const start = diagnostics.diagnostics.length;
            unit.node.accept(codeGen);
            unit.scripts = codeGen.scripts;
            unit.codegenWarnings = diagnostics.diagnostics.slice(start);
        }
        this.rootTable.lookups = null;
    }

    private reportCached(warnings: readonly CachedDiagnostic[], diagnostics: Diagnostics): void {
        for (const { type, sourceLocation, message, messageArgs } of warnings) {
            diagnostics.report(new Diagnostic(type, sourceLocation, message, ...messageArgs));
        }
    }

    protected createPointerChecker(diagnostics: Diagnostics, scripts: RuneScript[], cached: Map<ScriptSymbol, PointerSummary>, order: (RuneScript | ScriptSymbol)[]): PointerChecker {
        return new PointerChecker(diagnostics, scripts, this.commandPointers, this.features, cached, order);
    }

    protected optimize(scripts: RuneScript[]): void {}

    /**
     * Runs all [units] through the [ScriptWriter].
     */
    private write(units: CompileUnit[]): void {
        for (const unit of units) {
            if (unit.cached) {
                unit.cached.scripts.forEach((script, i) => {
                    if (script.output) {
                        this.scriptWriter.writeOutput(unit.symbols.get(i)!, script.output);
                    }
                });
                continue;
            }

            for (const script of unit.scripts) {
                if (this.isExcluded(script.sourceName)) {
                    unit.outputs.push(null);
                    continue;
                }

                const sourcePath = this.sourcePaths.find(sourcePath => script.sourceName.startsWith(sourcePath + path.sep));
                script.sourceName = path.relative(sourcePath, script.sourceName).replaceAll(path.sep, '/');
                unit.outputs.push(this.scriptWriter.write(script));
            }
        }
    }

    /**
     * Checks if [sourceName] is within any of the excluded paths.
     * Invalid [Path]s return with `false`.
     */
    private isExcluded(sourceName: string): boolean {
        if (this.excludePaths.length === 0) {
            return false;
        }

        let sourcePath: string;

        try {
            // Normalize + resolve
            sourcePath = path.normalize(path.resolve(sourceName));
        } catch {
            // Not a valid source path so the exclusions are not relevant.
            return false;
        }

        return this.excludePaths.some(excluded => {
            const excludedPath = path.normalize(excluded);

            return sourcePath === excludedPath || sourcePath.startsWith(excludedPath + path.sep);
        });
    }

    /**
     * Helper functions
     */
    normalizePath(p: string): string {
        return path.normalize(path.resolve(p));
    }

    private attachMacroLookup(macroExpansionMap: Map<string, MacroExpansionSpan[]>, macroRegistry: MacroRegistry): void {
        const handler = this.diagnosticsHandler;
        if (!(handler instanceof BaseDiagnosticsHandler)) {
            return;
        }

        handler.setMacroLookup((sourceName, line, column) => {
            const resolved = path.resolve(sourceName);
            const spans = macroExpansionMap.get(resolved) ?? macroExpansionMap.get(sourceName);
            if (!spans || spans.length === 0) {
                return null;
            }

            let best: MacroExpansionSpan | null = null;
            for (const span of spans) {
                if (line < span.startLine || line > span.endLine) {
                    continue;
                }
                if (line === span.startLine && column < span.startColumn) {
                    continue;
                }
                if (line === span.endLine && column > span.endColumn) {
                    continue;
                }

                if (!best) {
                    best = span;
                    continue;
                }

                const bestSize = (best.endLine - best.startLine) * 100000 + (best.endColumn - best.startColumn);
                const spanSize = (span.endLine - span.startLine) * 100000 + (span.endColumn - span.startColumn);
                if (spanSize < bestSize) {
                    best = span;
                }
            }

            if (!best) {
                return null;
            }

            let originLine = best.macroLine;
            let originColumn = 1;
            const macro = macroRegistry.macros.get(best.macroName);
            if (macro && line === best.startLine) {
                const offset = Math.max(0, column - best.startColumn);
                const substituted = MacroProcessor.applyArgs(macro.body, macro.args, best.argValues);
                const mapped = MacroProcessor.mapFlatIndexToLineCol(substituted, offset);
                if (mapped) {
                    originLine = macro.line + mapped.line;
                    originColumn = mapped.column;
                }
            }

            return {
                callSiteLine: best.callSiteLine,
                callSiteColumn: best.callSiteColumn,
                origin: {
                    name: best.macroName,
                    file: best.macroFile,
                    line: originLine,
                    column: originColumn
                }
            };
        });
    }

    /**
     * Should match Kotlin's recursive depth-first iteration close enough.
     */
    private walkTopDown(dir: string): string[] {
        let results: string[] = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                results = results.concat(this.walkTopDown(fullPath));
            } else {
                results.push(fullPath);
            }
        }
        return results;
    }
}
