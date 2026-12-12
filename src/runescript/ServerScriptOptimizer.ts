import { Instruction } from '#/compiler/codegen/Instruction.js';
import { Opcode } from '#/compiler/codegen/Opcode.js';

import { Label } from '#/compiler/codegen/script/Label.js';
import { RuneScript } from '#/compiler/codegen/script/RuneScript.js';
import { SwitchTable } from '#/compiler/codegen/script/SwitchTable.js';

import { LocalVariableSymbol } from '#/compiler/symbol/Symbol.js';

import { ArrayType } from '#/compiler/type/wrapped/ArrayType.js';

export type OptimizationLevel = 0 | 1 | 2;

export class ServerScriptOptimizer {
    constructor(private readonly level: OptimizationLevel) {}

    optimize(script: RuneScript): void {
        if (this.level === 0) {
            return;
        }

        let count = 0;
        let source = undefined;
        for (const { instructions } of script.blocks) {
            for (let i = 0; i < instructions.length; i++) {
                const instruction = instructions[i];
                if (instruction.source) {
                    source = instruction.source;
                } else {
                    instructions[i] = new Instruction(instruction.opcode, instruction.operand, source);
                }
            }
            count += instructions.length;
        }

        let previousCount: number;
        do {
            previousCount = count;
            this.simplifyControlFlow(script);
            if (this.level >= 2) {
                this.simplifyValues(script);
            }
            count = script.blocks.reduce((total, block) => total + block.instructions.length, 0);
        } while (count < previousCount);

        script.switchTables.length = 0;
        for (const { instructions } of script.blocks) {
            for (const { operand } of instructions) {
                if (operand instanceof SwitchTable) {
                    operand.id = script.switchTables.length;
                    script.switchTables.push(operand);
                }
            }
        }
    }

    private simplifyControlFlow(script: RuneScript): void {
        const { blocks } = script;
        const blockIndexes = new Map(blocks.map((block, index) => [block.label, index]));

        const resolveTarget = (label: Label): number => {
            const visited = new Set<number>();
            for (;;) {
                let index = blockIndexes.get(label)!;
                while (blocks[index].instructions.length === 0) {
                    index++;
                }
                const { opcode, operand } = blocks[index].instructions[0];
                if (opcode !== Opcode.Branch || visited.has(index)) {
                    return index;
                }
                visited.add(index);
                label = operand;
            }
        };

        const reachable = new Set<number>();
        const pending = [0];
        while (pending.length > 0) {
            const index = pending.pop()!;
            if (reachable.has(index)) {
                continue;
            }
            reachable.add(index);

            const { instructions } = blocks[index];
            let terminated = false;
            for (let i = 0; i < instructions.length && !terminated; i++) {
                const { opcode, operand, source } = instructions[i];
                if (operand instanceof Label) {
                    const target = resolveTarget(operand);
                    if (opcode === Opcode.Branch && blocks[target].instructions[0].opcode === Opcode.Return) {
                        instructions[i] = new Instruction(Opcode.Return, undefined, source);
                    } else {
                        instructions[i] = new Instruction(opcode, blocks[target].label, source);
                        pending.push(target);
                    }
                } else if (operand instanceof SwitchTable) {
                    for (const switchCase of operand.cases) {
                        const target = resolveTarget(switchCase.label);
                        switchCase.label = blocks[target].label;
                        pending.push(target);
                    }
                }

                if (TERMINAL_OPCODES.has(opcode)) {
                    instructions.length = i + 1;
                    terminated = true;
                }
            }
            if (!terminated) {
                pending.push(index + 1);
            }
        }

        const remaining = blocks.filter((block, index) => reachable.has(index) && block.instructions.length > 0);
        const referenced = new Set<Label>();
        for (let i = 0; i < remaining.length; i++) {
            const { instructions } = remaining[i];
            const next = remaining[i + 1]?.label;

            const branch = instructions[instructions.length - 1];
            if (branch.opcode === Opcode.Branch) {
                const condition = instructions[instructions.length - 2];
                const inverted = INVERTED_BRANCHES.get(condition?.opcode);
                if (branch.operand === next) {
                    instructions.pop();
                } else if (inverted && condition.operand === next) {
                    instructions.splice(-2, 2, new Instruction(inverted, branch.operand, condition.source));
                }
            }

            for (const { operand } of instructions) {
                if (operand instanceof Label) {
                    referenced.add(operand);
                } else if (operand instanceof SwitchTable) {
                    operand.cases.forEach(switchCase => referenced.add(switchCase.label));
                }
            }
        }

        blocks.length = 0;
        for (const block of remaining) {
            if (blocks.length > 0 && !referenced.has(block.label)) {
                blocks[blocks.length - 1].instructions.push(...block.instructions);
            } else {
                blocks.push(block);
            }
        }
    }

    private simplifyValues(script: RuneScript): void {
        const unusedAfter = this.findLocalsUnusedAfter(script);

        for (const { instructions } of script.blocks) {
            const output: Instruction<any>[] = [];
            for (const instruction of instructions) {
                const { opcode, operand, source } = instruction;
                const previous = output[output.length - 1];

                if (unusedAfter.has(instruction) && previous) {
                    const restoresStoredValue = opcode === Opcode.PushLocalVar && previous.opcode === Opcode.PopLocalVar && previous.operand === operand;
                    const storesUnusedValue = opcode === Opcode.PopLocalVar && PURE_PUSH_OPCODES.has(previous.opcode);
                    if (restoresStoredValue || storesUnusedValue) {
                        output.pop();
                        continue;
                    }
                }

                const operation = CONSTANT_OPERATIONS.get(opcode === Opcode.Command ? operand.name : opcode);
                if (operation && output.length >= operation.length) {
                    const args = output.slice(-operation.length);
                    if (args.every(arg => arg.opcode === Opcode.PushConstantInt)) {
                        const result = operation(...args.map(arg => arg.operand | 0));
                        if (Number.isFinite(result)) {
                            output.splice(-operation.length, operation.length, new Instruction(Opcode.PushConstantInt, result | 0, source));
                            continue;
                        }
                    }
                }

                if (opcode === Opcode.Command && operand.name === 'append' && previous?.opcode === Opcode.PushConstantString) {
                    const earlier = output[output.length - 2];
                    const index = output.length - (earlier?.opcode === Opcode.Command && earlier.operand.name === 'append' ? 3 : 2);
                    const text = output[index];
                    if (text?.opcode === Opcode.PushConstantString) {
                        output[index] = new Instruction(Opcode.PushConstantString, text.operand + previous.operand, text.source);
                        output.pop();
                        continue;
                    }
                }

                output.push(instruction);
            }
            instructions.length = 0;
            instructions.push(...output);
        }
    }

    private findLocalsUnusedAfter(script: RuneScript): Set<Instruction<any>> {
        const unusedAfter = new Set<Instruction<any>>();
        const { blocks, locals } = script;
        if (locals.all.length === 0 || locals.all.some(local => local.type instanceof ArrayType)) {
            return unusedAfter;
        }

        const liveAtStart = new Map(blocks.map(block => [block.label, new Set<LocalVariableSymbol>()]));
        let changed = true;
        while (changed) {
            changed = false;
            unusedAfter.clear();

            let live = new Set<LocalVariableSymbol>();
            for (let i = blocks.length - 1; i >= 0; i--) {
                const { label, instructions } = blocks[i];
                live = new Set(live);
                for (let j = instructions.length - 1; j >= 0; j--) {
                    const instruction = instructions[j];
                    const { opcode, operand } = instruction;
                    if (TERMINAL_OPCODES.has(opcode)) {
                        live.clear();
                    }
                    if (operand instanceof Label) {
                        liveAtStart.get(operand)!.forEach(local => live.add(local));
                    } else if (operand instanceof SwitchTable) {
                        for (const switchCase of operand.cases) {
                            liveAtStart.get(switchCase.label)!.forEach(local => live.add(local));
                        }
                    } else if (opcode === Opcode.PushLocalVar || opcode === Opcode.PopLocalVar) {
                        if (!live.has(operand)) {
                            unusedAfter.add(instruction);
                        }
                        if (opcode === Opcode.PushLocalVar) {
                            live.add(operand);
                        } else {
                            live.delete(operand);
                        }
                    }
                }
                if (live.size !== liveAtStart.get(label)!.size) {
                    liveAtStart.set(label, live);
                    changed = true;
                }
            }
        }
        return unusedAfter;
    }
}

const TERMINAL_OPCODES = new Set<Opcode<any>>([Opcode.Branch, Opcode.Jump, Opcode.Return]);

const PURE_PUSH_OPCODES = new Set<Opcode<any>>([Opcode.PushConstantInt, Opcode.PushConstantString, Opcode.PushConstantSymbol, Opcode.PushLocalVar]);

const INVERTED_BRANCHES = new Map<Opcode<any>, Opcode<Label>>([
    [Opcode.BranchNot, Opcode.BranchEquals],
    [Opcode.BranchEquals, Opcode.BranchNot],
    [Opcode.BranchLessThan, Opcode.BranchGreaterThanOrEquals],
    [Opcode.BranchGreaterThan, Opcode.BranchLessThanOrEquals],
    [Opcode.BranchLessThanOrEquals, Opcode.BranchGreaterThan],
    [Opcode.BranchGreaterThanOrEquals, Opcode.BranchLessThan]
]);

const CONSTANT_OPERATIONS = new Map<Opcode<any> | string, (...args: number[]) => number>([
    [Opcode.Add, (a, b) => a + b],
    [Opcode.Sub, (a, b) => a - b],
    [Opcode.Multiply, (a, b) => a * b],
    [Opcode.Divide, (a, b) => a / b],
    [Opcode.Modulo, (a, b) => a % b],
    [Opcode.And, (a, b) => a & b],
    [Opcode.Or, (a, b) => a | b],
    ['add', (a, b) => a + b],
    ['sub', (a, b) => a - b],
    ['multiply', (a, b) => a * b],
    ['divide', (a, b) => a / b],
    ['modulo', (a, b) => a % b],
    ['and', (a, b) => a & b],
    ['or', (a, b) => a | b],
    ['pow', (a, b) => Math.pow(a, b)],
    ['min', (a, b) => Math.min(a, b)],
    ['max', (a, b) => Math.max(a, b)],
    ['abs', a => Math.abs(a)],
    ['scale', (a, b, c) => (a * c) / b],
    ['coordx', coord => (coord < 0 ? NaN : (coord >> 14) & 0x3fff)],
    ['coordy', coord => (coord < 0 ? NaN : (coord >> 28) & 0x3)],
    ['coordz', coord => (coord < 0 ? NaN : coord & 0x3fff)],
    ['movecoord', (coord, x, y, z) => (coord < 0 ? NaN : ((((coord >> 28) + y) & 0x3) << 28) | ((((coord >> 14) + x) & 0x3fff) << 14) | ((coord + z) & 0x3fff))]
]);
