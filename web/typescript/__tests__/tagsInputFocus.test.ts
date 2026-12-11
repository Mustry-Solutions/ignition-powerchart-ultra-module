import { TagRules } from '../chart/tagInput';
import { TagsInput, TagsInputProps } from '../component/TagsInput';

const rules: TagRules = { offered: ['Energy', 'Quality'], usersCreate: true };

/** A tags input as React holds it, its props followed as it changes them, and its input a stand-in that counts focus. */
function live(start: Partial<TagsInputProps> = {}) {
    const props: TagsInputProps = { tags: [], rules, used: [], draft: '', onChange: () => undefined, ...start };
    props.onChange = (tags, draft) => { props.tags = tags; props.draft = draft; };
    const input: any = new TagsInput(props);
    input.props = props;
    input.setState = (u: any) => { input.state = { ...input.state, ...(typeof u === 'function' ? u(input.state, input.props) : u) }; };
    const focus = jest.fn();
    input.input = { focus };
    return { input, props, focus };
}

/** Every element of a rendered tree with this test id. */
function byTestId(node: any, id: string, out: any[] = []): any[] {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
        node.forEach((n) => byTestId(n, id, out));
        return out;
    }
    if (node.props?.['data-testid'] === id) out.push(node);
    byTestId(node.props?.children, id, out);
    return out;
}

/** The buttons of a rendered tree whose aria-label starts so. */
function byLabel(node: any, label: string, out: any[] = []): any[] {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
        node.forEach((n) => byLabel(n, label, out));
        return out;
    }
    if (typeof node.props?.['aria-label'] === 'string' && node.props['aria-label'].startsWith(label)) out.push(node);
    byLabel(node.props?.children, label, out);
    return out;
}

describe('the tags input lists the tags to pick', () => {
    const many = Array.from({ length: 30 }, (_, i) => `Area ${i + 1}`);

    test('kept to the configuration\'s tags: every one, in a list that scrolls, nothing more to find', () => {
        const { input } = live({ rules: { offered: many, usersCreate: false } });
        const tree = input.render();
        expect(byTestId(tree, 'pcu-tag-suggestion')).toHaveLength(30);
        expect(byTestId(tree, 'pcu-tag-suggestions')[0].props.className).toContain('pcu-chips--all');
        expect(byTestId(tree, 'pcu-tag-more')).toEqual([]);
    });

    test('users making their own: the first suggestions and how many more typing finds', () => {
        const { input } = live({ rules: { offered: [], usersCreate: true }, used: many });
        const tree = input.render();
        expect(byTestId(tree, 'pcu-tag-suggestion')).toHaveLength(8);
        expect(byTestId(tree, 'pcu-tag-suggestions')[0].props.className).not.toContain('pcu-chips--all');
        expect(byTestId(tree, 'pcu-tag-more')[0].props.children).toEqual(['22', ' more: type to find them']);
    });
});

describe('the tags input keeps the focus in the dialog', () => {
    test('a suggestion picked from the keyboard puts the focus back on the input, the suggestion gone', () => {
        const { input, props, focus } = live();
        const [first] = byTestId(input.render(), 'pcu-tag-suggestion');
        // (Enter or Space on a focused button clicks it: the button goes once the tag is chosen.)
        first.props.onClick();
        expect(props.tags).toEqual(['Energy']);
        expect(byTestId(input.render(), 'pcu-tag-suggestion').map((b: any) => b.key)).toEqual(['Quality']);
        expect(focus).toHaveBeenCalledTimes(1);
    });

    test('a tag removed with its × from the keyboard puts the focus back on the input', () => {
        const { input, props, focus } = live({ tags: ['Energy', 'Line 1'] });
        const [x] = byLabel(input.render(), 'Remove the tag Energy');
        x.props.onClick({ stopPropagation: () => undefined });
        expect(props.tags).toEqual(['Line 1']);
        expect(byLabel(input.render(), 'Remove the tag Energy')).toEqual([]);
        expect(focus).toHaveBeenCalledTimes(1);
    });
});

describe('the tags to pick are one tab stop', () => {
    const many = Array.from({ length: 30 }, (_, i) => `Area ${i + 1}`);
    const key = (k: string) => ({ key: k, preventDefault: jest.fn() });

    test('one of them takes Tab; the arrow keys, Home and End move it and the focus', () => {
        const { input } = live({ rules: { offered: many, usersCreate: false } });
        const stops = () => byTestId(input.render(), 'pcu-tag-suggestion').map((b: any) => b.props.tabIndex);
        expect(stops().filter((t: number) => t === 0)).toHaveLength(1);
        expect(stops()[0]).toBe(0);
        const offers = many.map(() => ({ focus: jest.fn() }));
        input.offers = offers;
        const press = (k: string) => {
            const i = stops().indexOf(0);
            const e = key(k);
            byTestId(input.render(), 'pcu-tag-suggestion')[i].props.onKeyDown(e);
            return e;
        };
        expect(press('ArrowRight').preventDefault).toHaveBeenCalled();
        expect(stops().indexOf(0)).toBe(1);
        expect(offers[1].focus).toHaveBeenCalled();
        press('End');
        expect(stops().indexOf(0)).toBe(29);
        expect(offers[29].focus).toHaveBeenCalled();
        press('ArrowDown');
        expect(stops().indexOf(0)).toBe(29);
        press('Home');
        expect(stops().indexOf(0)).toBe(0);
        press('ArrowLeft');
        expect(stops().indexOf(0)).toBe(0);
        // (Another key is left to the button: Enter and Space click it, which picks the tag.)
        expect(press('a').preventDefault).not.toHaveBeenCalled();
    });

    test('picked from the keyboard: the tag is the chart\'s and the focus goes back to the input', () => {
        const { input, props, focus } = live({ rules: { offered: many, usersCreate: false } });
        byTestId(input.render(), 'pcu-tag-suggestion')[2].props.onClick();
        expect(props.tags).toEqual(['Area 3']);
        expect(focus).toHaveBeenCalled();
    });

    test('nothing to pick and none to make: no input, a line that says so', () => {
        const { input } = live({ rules: { offered: [], usersCreate: false } });
        const tree = input.render();
        expect(byTestId(tree, 'pcu-dialog-tags')).toEqual([]);
        expect(byTestId(tree, 'pcu-tag-suggestions')).toEqual([]);
        expect(byTestId(tree, 'pcu-tags-none')).toHaveLength(1);
        expect(byTestId(tree, 'pcu-tags-only-offered')).toEqual([]);
        // (A chart's tags from before are still shown, and can be taken off.)
        const kept = live({ rules: { offered: [], usersCreate: false }, tags: ['Old'] });
        expect(byTestId(kept.input.render(), 'pcu-tag-chosen')).toHaveLength(1);
    });
});
