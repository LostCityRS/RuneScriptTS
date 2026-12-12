import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { deserialize, serialize } from 'v8';

import { PointerSummary } from '#/compiler/codegen/script/config/PointerChecker.js';

import { Diagnostic } from '#/compiler/diagnostics/Diagnostic.js';

import { ScriptSymbol } from '#/compiler/symbol/ScriptSymbol.js';
import { BasicSymbol, ConstantSymbol, RuneScriptSymbol } from '#/compiler/symbol/Symbol.js';
import { SymbolTable } from '#/compiler/symbol/SymbolTable.js';

import { IdProvider } from '#/compiler/writer/BaseScriptWriter.js';
import { ScriptOutput } from '#/compiler/writer/ScriptWriter.js';

export type CachedScript = {
    trigger: string;
    name: string;
    parameters: string[];
    returns: string[];
    pointers: PointerSummary | null;
    output: ScriptOutput | null;
};

export type CachedDiagnostic = Pick<Diagnostic, 'type' | 'sourceLocation' | 'message' | 'messageArgs'>;

export type CachedFile = {
    hash: string;
    lookups: string[];
    typeWarnings: readonly CachedDiagnostic[];
    codegenWarnings: readonly CachedDiagnostic[];
    scripts: CachedScript[];
};

type CacheData = {
    key: string;
    files: Map<string, CachedFile>;
    symbols: Map<string, string>;
};

export class CompileCache {
    files = new Map<string, CachedFile>();
    private symbols = new Map<string, string>();

    constructor(
        private readonly file: string,
        private readonly key: string,
        private readonly idProvider: IdProvider
    ) {
        if (!fs.existsSync(file)) {
            return;
        }

        try {
            const data = deserialize(fs.readFileSync(file)) as CacheData;
            if (data.key === key) {
                this.files = data.files;
                this.symbols = data.symbols;
            }
        } catch {
            return;
        }
    }

    static hash(source: string): string {
        return createHash('sha1').update(source).digest('base64');
    }

    changedSymbols(table: SymbolTable): Set<string> {
        const changed = new Set<string>();
        for (const [name, description] of this.symbols) {
            if (this.describe(table, name) !== description) {
                changed.add(name);
            }
        }
        return changed;
    }

    save(table: SymbolTable, files: Map<string, CachedFile>): void {
        const symbols = new Map<string, string>();
        for (const { lookups } of files.values()) {
            for (const name of lookups) {
                if (!symbols.has(name)) {
                    symbols.set(name, this.describe(table, name));
                }
            }
        }

        const data: CacheData = { key: this.key, files, symbols };
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(`${this.file}.tmp`, serialize(data));
        fs.renameSync(`${this.file}.tmp`, this.file);
    }

    private describe(table: SymbolTable, name: string): string {
        let description = '';
        for (const symbol of table.findAll<RuneScriptSymbol>(name)) {
            if (symbol instanceof ScriptSymbol) {
                description += `[${symbol.trigger.identifier},${symbol.name}](${symbol.parameters.representation})(${symbol.returns.representation})${this.idProvider.get(symbol)}\n`;
            } else if (symbol instanceof BasicSymbol) {
                description += `${symbol.type.representation} ${symbol.name} ${symbol.isProtected} ${this.idProvider.get(symbol)}\n`;
            } else if (symbol instanceof ConstantSymbol) {
                description += `^${symbol.name}=${JSON.stringify(symbol.value)}\n`;
            }
        }
        return description;
    }
}
