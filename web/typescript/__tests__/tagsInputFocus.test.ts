import { TagRules } from '../chart/tagInput';
import { TagsInput, TagsInputProps } from '../component/TagsInput';
import { SaveDialog } from '../component/Dialogs';
import { RESTORE_FOCUS_WAIT_MS, SidePanel } from '../component/SidePanel';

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

    test('says how many more right under the suggestions, above the chart\'s own tags', () => {
        const { input } = live({ rules: { offered: [], usersCreate: true, carried: ['Plant, east'] }, used: many });
        const order: string[] = [];
        const walk = (node: any) => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) return node.forEach(walk);
            const id = node.props?.['data-testid'];
            if (['pcu-tag-suggestions', 'pcu-tag-more', 'pcu-tag-own-head', 'pcu-tag-own'].includes(id)) order.push(id);
            walk(node.props?.children);
        };
        walk(input.render());
        expect(order).toEqual(['pcu-tag-suggestions', 'pcu-tag-more', 'pcu-tag-own-head', 'pcu-tag-own']);
    });
});

describe('the tags input keeps the focus in the dialog', () => {
    test('a suggestion picked from the keyboard keeps the focus in the list, on the next one, then on the input', () => {
        const { input, props, focus } = live();
        const offers = [{ focus: jest.fn() }, { focus: jest.fn() }];
        input.offers = offers;
        const before = { ...props };
        const [first] = byTestId(input.render(), 'pcu-tag-suggestion');
        // (Enter or Space on a focused button clicks it, with no press: the button goes once the tag is chosen.)
        first.props.onClick({ detail: 0 });
        expect(props.tags).toEqual(['Energy']);
        expect(byTestId(input.render(), 'pcu-tag-suggestion').map((b: any) => b.key)).toEqual(['Quality']);
        input.componentDidUpdate(before);
        expect(offers[0].focus).toHaveBeenCalledTimes(1);
        expect(focus).not.toHaveBeenCalled();
        // (The last one picked: none left, the input takes the focus.)
        const again = { ...props };
        byTestId(input.render(), 'pcu-tag-suggestion')[0].props.onClick({ detail: 0 });
        expect(byTestId(input.render(), 'pcu-tag-suggestion')).toEqual([]);
        input.componentDidUpdate(again);
        expect(focus).toHaveBeenCalledTimes(1);
    });

    test('a suggestion clicked with a mouse leaves the focus on the input', () => {
        const { input, props, focus } = live();
        byTestId(input.render(), 'pcu-tag-suggestion')[1].props.onClick({ detail: 1 });
        expect(props.tags).toEqual(['Quality']);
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

    test('picked from the keyboard: the tag is the chart\'s and the focus and tab stop go to the next one', () => {
        const { input, props, focus } = live({ rules: { offered: many, usersCreate: false } });
        const offers = many.map(() => ({ focus: jest.fn() }));
        input.offers = offers;
        const before = { ...props };
        byTestId(input.render(), 'pcu-tag-suggestion')[2].props.onClick({ detail: 0 });
        expect(props.tags).toEqual(['Area 3']);
        input.render();
        input.componentDidUpdate(before);
        expect(offers[2].focus).toHaveBeenCalled();
        expect(byTestId(input.render(), 'pcu-tag-suggestion').map((b: any) => b.props.tabIndex).indexOf(0)).toBe(2);
        expect(focus).not.toHaveBeenCalled();
    });

    test('another text typed puts the tab stop back on the first', () => {
        const { input, props } = live({ rules: { offered: many, usersCreate: false } });
        input.offers = many.map(() => ({ focus: jest.fn() }));
        byTestId(input.render(), 'pcu-tag-suggestion')[0].props.onKeyDown({ key: 'End', preventDefault: jest.fn() });
        expect(input.state.active).toBe(29);
        const before = { ...props };
        props.draft = 'Area';
        input.componentDidUpdate(before);
        expect(input.state.active).toBe(0);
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

    test('none offered, the chart\'s own taken off in Rename: put back from "This chart\'s tags", no "none to pick"', () => {
        const { input, props } = live({ rules: { offered: [], usersCreate: false, carried: ['Old'] } });
        const tree = input.render();
        expect(byTestId(tree, 'pcu-tags-none')).toEqual([]);
        expect(byTestId(tree, 'pcu-dialog-tags')).toHaveLength(1);
        expect(byTestId(tree, 'pcu-tag-suggestions')).toEqual([]);
        expect(byTestId(tree, 'pcu-tag-own')[0].props['aria-label']).toBe("This chart's tags");
        expect(byTestId(tree, 'pcu-tags-only-offered')[0].props.children).toBe('This configuration offers no tags: this chart can keep only its own.');
        byTestId(tree, 'pcu-tag-suggestion')[0].props.onClick({ detail: 1 });
        expect(props.tags).toEqual(['Old']);
    });
});

describe('the chart\'s own tags in Rename', () => {
    test('where users make their own: a folder\'s tag with a comma, taken off, is offered under "This chart\'s tags" and put back whole', () => {
        const { input, props } = live({ rules: { offered: ['Energy'], usersCreate: true, carried: ['Plant, east'] }, used: ['Shift'] });
        const tree = input.render();
        expect(byTestId(tree, 'pcu-tag-suggestions')[0].props['aria-label']).toBe('Suggested tags');
        const own = byTestId(tree, 'pcu-tag-own');
        expect(own[0].props['aria-label']).toBe("This chart's tags");
        // (Under a visible heading of its own, which a screen reader reads once, as the group's name.)
        const head = byTestId(tree, 'pcu-tag-own-head');
        expect(head).toHaveLength(1);
        expect(head[0].props['aria-hidden']).toBe('true');
        expect([head[0].props.children].flat().join('')).toBe("This chart's tags");
        // (One tab stop over both groups.)
        const buttons = byTestId(tree, 'pcu-tag-suggestion');
        expect(buttons.map((b: any) => b.key)).toEqual(['Energy', 'Shift', 'Plant, east']);
        expect(buttons.filter((b: any) => b.props.tabIndex === 0)).toHaveLength(1);
        buttons[2].props.onClick({ detail: 1 });
        expect(props.tags).toEqual(['Plant, east']);
        expect(byTestId(input.render(), 'pcu-tag-own')).toEqual([]);
        expect(byTestId(input.render(), 'pcu-tag-own-head')).toEqual([]);
    });
});

describe('a keyboard pick that took a text typed away', () => {
    test('puts the focus on the input, the list being another', () => {
        const { input, props, focus } = live({ draft: 'qual' });
        const offers = [{ focus: jest.fn() }, { focus: jest.fn() }];
        input.offers = offers;
        const before = { ...props };
        const [quality] = byTestId(input.render(), 'pcu-tag-suggestion');
        expect(quality.key).toBe('Quality');
        quality.props.onClick({ detail: 0 });
        expect(props.tags).toEqual(['Quality']);
        expect(props.draft).toBe('');
        input.componentDidUpdate(before);
        expect(focus).toHaveBeenCalledTimes(1);
        expect(offers[0].focus).not.toHaveBeenCalled();
    });
});

describe('without an input', () => {
    test('a refusal of a text typed before is not said', () => {
        const { input } = live({ rules: { offered: [], usersCreate: false }, refused: 'Not saved: "x" is not one of this configuration\'s tags.' });
        expect(byTestId(input.render(), 'pcu-tag-refused')).toEqual([]);
    });
});

describe('the Save dialog\'s tags', () => {
    const dialog = (tagRules: TagRules) => {
        const saved: any[] = [];
        const d: any = new SaveDialog({ mode: 'save', initial: { title: 'Kiln', tags: [], visibility: 'private', roles: [] },
            canShare: true, tagRules, usedTags: [], roleSuggestions: [], busy: false, error: null,
            onSubmit: (v) => saved.push(v), onClose: () => undefined });
        d.setState = (u: any) => { d.state = { ...d.state, ...u }; };
        return { d, saved };
    };

    test('a text typed is saved as a tag while there is an input for it', () => {
        const { d, saved } = dialog({ offered: [], usersCreate: true });
        d.state = { ...d.state, tagDraft: 'Line 1' };
        d.submit();
        expect(saved[0].tags).toEqual(['Line 1']);
    });

    test('without an input (no tags to pick, as a configuration changed meanwhile), a text typed before stops nothing', () => {
        const { d, saved } = dialog({ offered: [], usersCreate: false });
        d.state = { ...d.state, tagDraft: 'Line 1' };
        d.submit();
        expect(d.state.tagRefused).toBeNull();
        expect(saved).toHaveLength(1);
        expect(saved[0].tags).toEqual([]);
    });
});

describe('the focus after a failed Restore', () => {
    const panel = (deleted: unknown, failedAt: number) => {
        const p: any = Object.create(SidePanel.prototype);
        p.props = { deleted };
        p.restoreFocus = { id: 'a', rows: ['a', 'b'], started: true, failedWith: [], failedAt };
        return p;
    };

    test('is moved no more once the list read after it failed', () => {
        const p = panel({ items: null, more: false, restoreDays: 30, error: 'The gateway did not answer in time.', restoring: [] },
            performance.now());
        p.focusAfterRestore();
        expect(p.restoreFocus).toBeNull();
    });

    test('is moved no more once that read is later than RESTORE_FOCUS_WAIT_MS', () => {
        const p = panel({ items: [], more: false, restoreDays: 30, error: null, restoring: [] },
            performance.now() - RESTORE_FOCUS_WAIT_MS - 1);
        p.focusAfterRestore();
        expect(p.restoreFocus).toBeNull();
    });
});
