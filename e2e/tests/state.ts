/** A version-1 URL state with these tag pens, for tests that craft links. */
export function encodeStateForTest(paths: string[]): string {
    const state = { pens: paths.map((path, i) => ({ id: `p${i + 1}`, kind: 'tag', color: '#2a78d6', path })), live: true,
        span: 3600000 };
    return `1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`;
}
