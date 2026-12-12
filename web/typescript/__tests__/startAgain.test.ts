import { startAgain, timeoutText, WRITES } from '../component/errors';

/** A gateway's refusal as the delegate gives it (gateway.ts GatewayError: a message with its code). */
class GatewayError extends Error {
    constructor(public code: string, message: string) {
        super(message);
    }
}

describe('a start that failed', () => {
    test('is made again after the shared backoff when it did not come through this time, and says so', () => {
        const busy = new GatewayError('busy', 'The gateway is busy.');
        expect(startAgain(busy, 0)).toEqual({ wait: 10_000, text: 'The gateway is busy. Trying again in 10 s.' });
        expect(startAgain(busy, 1)!.wait).toBe(20_000);
        expect(startAgain(busy, 5)!.wait).toBe(60_000);
        expect(startAgain(new GatewayError('timeout', 'The gateway did not answer in time.'), 0)!.text)
            .toBe('The gateway did not answer in time. Trying again in 10 s.');
        // A dropped connection, and the chart not started on the gateway yet.
        expect(startAgain(new GatewayError('offline', 'Not connected to the gateway.'), 2)!.text)
            .toBe('Not connected to the gateway. Trying again in 40 s.');
        expect(startAgain(new GatewayError('notConfigured', 'The chart has not started yet. Try again in a moment.'), 0)).not.toBeNull();
    });

    test('a refusal or another failure is said as it is, not tried again', () => {
        expect(startAgain(new GatewayError('forbidden', 'Not allowed.'), 0)).toBeNull();
        expect(startAgain(new GatewayError('error', 'The request failed.'), 0)).toBeNull();
        expect(startAgain(new Error('no code'), 0)).toBeNull();
    });
});

describe('a request the browser stopped waiting for (Fable, round 30)', () => {
    test('a write says it may still have been made and where to look: saved charts and stars in the Charts tab, notes in the notes list', () => {
        for (const op of ['charts.create', 'charts.update', 'charts.delete', 'charts.star']) {
            expect(timeoutText(op)).toBe('The gateway did not answer in time: it may still have been made. Look at the Charts tab before you try again.');
        }
        for (const op of ['notes.save', 'notes.delete']) {
            expect(timeoutText(op)).toBe('The gateway did not answer in time: it may still have been made. Look at the notes list before you try again.');
        }
        expect(Object.keys(WRITES).sort()).toEqual(['charts.create', 'charts.delete', 'charts.restore', 'charts.star', 'charts.update', 'notes.delete', 'notes.save']);
    });

    test('a read says only that it was not answered', () => {
        for (const op of ['charts.list', 'charts.open', 'history', 'notes', 'toString', '__proto__']) {
            expect(timeoutText(op)).toBe('The gateway did not answer in time.');
        }
    });
});
