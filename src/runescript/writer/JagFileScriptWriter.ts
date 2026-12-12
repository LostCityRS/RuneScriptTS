import fs from 'fs';
import path from 'path';

import { IdProvider } from '#/compiler/writer/BaseScriptWriter.js';

import { RuneScript } from '#/compiler/codegen/script/RuneScript.js';

import { BinaryScriptWriter } from '#/runescript/writer/BinaryScriptWriter.js';

/**
 * A [BinaryFileScriptWriter] implementation that writes to `script.dat` and `script.idx`.
 */
export class JagFileScriptWriter extends BinaryScriptWriter {
    private readonly output: string;
    private readonly buffers = new Map<number, Buffer>();

    private static readonly VERSION = 27;

    constructor(output: string, idProvider: IdProvider) {
        super(idProvider);
        this.output = output;

        if (!fs.existsSync(output)) {
            fs.mkdirSync(output, { recursive: true });
        }

        if (!fs.statSync(output).isDirectory()) {
            throw new Error(`${path.resolve(output)} is not a directory.`);
        }
    }

    override outputScript(script: RuneScript, data: Buffer): void {
        const id = this.idProvider.get(script.symbol);

        this.buffers.set(id, data);
    }

    override close(): void {
        let lastId = 0;
        for (const id of this.buffers.keys()) {
            lastId = Math.max(lastId, id);
        }

        const header = Buffer.alloc(8);
        header.writeInt32BE(lastId + 1, 0);
        header.writeInt32BE(JagFileScriptWriter.VERSION, 4);

        const idx = Buffer.alloc((lastId + 2) * 4);
        idx.writeInt32BE(lastId + 1, 0);

        const dat: Buffer[] = [header];
        for (let i = 0; i <= lastId; i++) {
            const buffer = this.buffers.get(i);
            if (buffer) {
                idx.writeInt32BE(buffer.length, (i + 1) * 4);
                dat.push(buffer);
            }
        }

        fs.writeFileSync(path.join(this.output, 'script.dat'), Buffer.concat(dat));
        fs.writeFileSync(path.join(this.output, 'script.idx'), idx);
    }
}
