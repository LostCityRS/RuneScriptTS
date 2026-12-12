import { Instruction } from '#/compiler/codegen/Instruction.js';

/**
 * Represents a node in the control flow graph containing a single instruction.
 */
export class InstructionNode {
    private static readonly NONE: InstructionNode[] = [];

    public readonly instruction?: Instruction<any>;
    public previous: InstructionNode[] = InstructionNode.NONE;
    public index = -1;

    constructor(instruction?: Instruction<any>) {
        this.instruction = instruction;
    }

    public addNext(node: InstructionNode): void {
        if (node.previous === InstructionNode.NONE) {
            node.previous = [this];
        } else {
            node.previous.push(this);
        }
    }

    public toString(): string {
        return `InstructionNode(instruction=${this.instruction})`;
    }
}
