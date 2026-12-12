import { RuneScript } from '#/compiler/codegen/script/RuneScript.js';

import { ScriptSymbol } from '#/compiler/symbol/ScriptSymbol.js';

export type ScriptReference = {
    type: string;
    id: number;
};

export type ScriptOutput = {
    data: Uint8Array;
    references: ScriptReference[];
};

export interface ScriptWriter {
    write(script: RuneScript): ScriptOutput;
    writeOutput(symbol: ScriptSymbol, output: ScriptOutput): void;
    close?(): void;
}
