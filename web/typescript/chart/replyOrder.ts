/**
 * The order of replies to reads that can overlap, such as a tag's info and limits read again while
 * an earlier read is still on its way: each read takes a number when it is sent, and a reply is used
 * for a key (a tag's path) only when no reply to a later read has been used for it. A reset (the
 * chart's configuration changed) drops every reply to a read sent before it. Pure.
 */
export class ReplyOrder {
    private next = 1;
    private floor = 0;
    private used = new Map<string, number>();

    /** The number of a read about to be sent. */
    issue(): number {
        return this.next++;
    }

    /** Whether the reply to read `seq` may set what is kept for `key`; if so, it is now the latest for it. */
    accept(key: string, seq: number): boolean {
        if (seq <= this.floor || seq < (this.used.get(key) ?? 0)) return false;
        this.used.set(key, seq);
        return true;
    }

    /** Replies to every read sent so far are dropped from now on. */
    reset(): void {
        this.floor = this.next - 1;
        this.used.clear();
    }
}
