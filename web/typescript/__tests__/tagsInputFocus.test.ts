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
