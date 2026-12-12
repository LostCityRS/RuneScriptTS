import { CharStream, IntStream, Token, type Interval } from 'antlr4ng';

export class StringCharStream implements CharStream {
    public name = '';
    public index = 0;

    public static fromString(text: string): CharStream {
        return /[\ud800-\udfff]/.test(text) ? CharStream.fromString(text) : new StringCharStream(text);
    }

    private constructor(private readonly text: string) {}

    public get size(): number {
        return this.text.length;
    }

    public reset(): void {
        this.index = 0;
    }

    public consume(): void {
        if (this.index >= this.text.length) {
            throw new Error('cannot consume EOF');
        }
        this.index += 1;
    }

    public LA(offset: number): number {
        if (offset === 0) {
            return 0;
        }
        if (offset < 0) {
            offset += 1;
        }
        const pos = this.index + offset - 1;
        if (pos < 0 || pos >= this.text.length) {
            return Token.EOF;
        }
        return this.text.charCodeAt(pos);
    }

    public mark(): number {
        return -1;
    }

    public release(): void {}

    public seek(index: number): void {
        this.index = index <= this.index ? index : Math.min(index, this.text.length);
    }

    public getTextFromRange(start: number, stop: number): string {
        return this.text.slice(start, Math.min(stop, this.text.length - 1) + 1);
    }

    public getTextFromInterval(interval: Interval): string {
        return this.getTextFromRange(interval.start, interval.stop);
    }

    public toString(): string {
        return this.text;
    }

    public getSourceName(): string {
        return this.name || IntStream.UNKNOWN_SOURCE_NAME;
    }
}
