import fs from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

import { CompileCache } from '#/compiler/CompileCache.js';

import { PointerHolder } from '#/compiler/pointer/PointerHolder.js';
import { PointerType } from '#/compiler/pointer/PointerType.js';

import { StrictFeatureLevel } from '#/compiler/StrictFeatureLevel.js';
import { CompilerTypeInfo } from '#/runescript/CompilerTypeInfo.js';
import { ServerScriptCompiler } from '#/runescript/ServerScriptCompiler.js';
import { OptimizationLevel } from '#/runescript/ServerScriptOptimizer.js';
import { SymbolMapper } from '#/runescript/SymbolMapper.js';

import { ScriptReference } from '#/compiler/writer/ScriptWriter.js';

import { BinaryScriptWriter } from '#/runescript/writer/BinaryScriptWriter.js';
import { JagFileScriptWriter } from '#/runescript/writer/JagFileScriptWriter.js';
import { Js5PackScriptWriter } from '#/runescript/writer/Js5PackScriptWriter.js';

export function CompileServerScript(config?: {
    sourcePaths?: string[];
    symbols?: Record<string, CompilerTypeInfo>;
    excludePaths?: string[];
    checkPointers?: boolean;
    features?: StrictFeatureLevel;
    optimizationLevel?: OptimizationLevel;
    cache?: string;
    writer?: {
        jag?: {
            output: string;
        };
        js5?: {
            output: string;
        };
    };
}): ScriptReference[] {
    if (typeof config.symbols === 'undefined' || typeof config.symbols['command'] === 'undefined' || typeof config.symbols['runescript'] === 'undefined') {
        throw new Error('Core symbols missing from compiler. Please provide command and runescript symbols.');
    }

    // default config
    let sourcePaths: string[] = ['../content/scripts'];
    let excludePaths: string[] = [];
    let checkPointers: boolean = true;

    let jagWriterConfig = { output: './data/pack/server' };
    let js5WriterConfig = null;

    // override with user settings
    if (typeof config !== 'undefined') {
        if (typeof config.sourcePaths !== 'undefined') {
            sourcePaths = config.sourcePaths;
        }

        if (typeof config.excludePaths !== 'undefined') {
            excludePaths = config.excludePaths;
        }

        if (typeof config.checkPointers !== 'undefined') {
            checkPointers = config.checkPointers;
        }

        if (typeof config.writer !== 'undefined') {
            if (typeof config.writer.jag !== 'undefined') {
                jagWriterConfig = config.writer.jag;
                js5WriterConfig = null;
            } else if (typeof config.writer.js5 !== 'undefined') {
                js5WriterConfig = config.writer.js5;
                jagWriterConfig = null;
            }
        }
    }

    sourcePaths.map(p => resolve(p));
    excludePaths.map(p => resolve(p));

    const mapper = new SymbolMapper();
    let writer: BinaryScriptWriter;

    if (jagWriterConfig) {
        writer = new JagFileScriptWriter(resolve(jagWriterConfig.output), mapper);
    } else if (js5WriterConfig) {
        writer = new Js5PackScriptWriter(resolve(js5WriterConfig.output), mapper);
    } else {
        throw new Error('No writer configured.');
    }

    const commandPointers = new Map<string, PointerHolder>();
    loadSpecialSymbols(config.symbols['command'], config.symbols['runescript'], mapper, commandPointers, checkPointers);

    const compiler = new ServerScriptCompiler(sourcePaths, excludePaths, writer, commandPointers, config.symbols, mapper, config.features ?? {}, config.optimizationLevel);
    if (config.cache) {
        const options = [sourcePaths, excludePaths, checkPointers, config.features, config.optimizationLevel, config.symbols['command']];
        const key = CompileCache.hash(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8') + JSON.stringify(options));
        compiler.cache = new CompileCache(resolve(config.cache), key, mapper);
    }
    compiler.setup();
    compiler.run('rs2');

    return [...writer.references.values()];
}

function loadSpecialSymbols(commandInfo: CompilerTypeInfo, scriptInfo: CompilerTypeInfo, mapper: SymbolMapper, commandPointers: Map<string, PointerHolder>, checkPointers: boolean) {
    for (const [key, name] of Object.entries(commandInfo.map)) {
        const id = parseInt(key);

        if (checkPointers && (commandInfo.require[key] || commandInfo.set[key] || commandInfo.corrupt[key])) {
            const required = parsePointerList(commandInfo.require[key]);
            const required2 = parsePointerList(commandInfo.require2[key]);
            const setter = parsePointerList(commandInfo.set[key]);
            const setter2 = parsePointerList(commandInfo.set2[key]);
            const conditionalSet = commandInfo.conditional[key] ?? false;
            const corrupted = parsePointerList(commandInfo.corrupt[key]);
            const corrupted2 = parsePointerList(commandInfo.corrupt2[key]);

            commandPointers.set(name, { required, set: setter, conditionalSet, corrupted } as PointerHolder);

            if (required2.size || setter2.size || corrupted2.size) {
                commandPointers.set(`.${name}`, { required: required2, set: setter2, conditionalSet, corrupted: corrupted2 });
            }
        }

        mapper.putCommand(id, name);
    }

    for (const [key, name] of Object.entries(scriptInfo.map)) {
        const id = parseInt(key);

        mapper.putScript(id, name);
    }
}

function parsePointerList(text?: string): Set<PointerType> {
    if (!text || text === 'none') return new Set();
    const pointers = new Set<PointerType>();
    const names = text.split(',');
    for (const name of names) {
        const ptr = PointerType.forName(name);
        if (ptr) pointers.add(ptr);
        else throw new Error(`Invalid pointer name: ${name}.`);
    }
    return pointers;
}
