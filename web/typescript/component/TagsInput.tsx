/**
 * The tags input of the Save, Save a copy and Rename dialogs: the chart's tags as chips (× takes one
 * off), an input where typing then Enter or a comma adds a tag and Backspace in an empty input takes
 * the last off, and suggestions under it (the configuration's tags first, then those used in the
 * list). When users may not make tags it adds only the configuration's, and says so. The rules are
 * `chart/tagInput.ts`'.
 */
import * as React from 'react';
import { addTag, addTags, composing, endsTags, enterPick, removeLast, removeTag, tagOffers, TagRules } from '../chart/tagInput';

export interface TagsInputProps {
    tags: string[];
    rules: TagRules;
    /** Tags used in the list, the most used first. */
    used: string[];
    /** The text typed and not yet a tag (it is added when the dialog saves). */
    draft: string;
    /** Why the dialog did not save the tag typed (said here until the text typed changes). */
    refused?: string | null;
    onChange(tags: string[], draft: string): void;
}

interface State {
    refused: string | null;
}

export class TagsInput extends React.Component<TagsInputProps, State> {
    state: State = { refused: null };
    private input: HTMLInputElement | null = null;

    private add(text: string) {
        const r = addTags(this.props.tags, text, this.props.rules);
        this.setState({ refused: r.refused ?? null });
        this.props.onChange(r.tags, r.refused ? r.rest : '');
    }

    /** A suggestion picked: the tag whole, whatever it holds; what was typed goes. */
    private pick(tag: string) {
        const r = addTag(this.props.tags, tag, this.props.rules);
        this.setState({ refused: r.refused ?? null });
        this.props.onChange(r.tags, r.refused ? this.props.draft : '');
    }

    /**
     * The focus back on the tags input: a suggestion picked or a tag removed from the keyboard takes away the
     * button that had it, and a focus left on nothing would keep Escape from the dialog.
     */
    private refocus() {
        this.input?.focus();
    }

    render() {
        const p = this.props;
        const { shown: offered, more } = tagOffers(p.tags, p.draft, p.rules, p.used);
        // (Users kept to the configuration's tags see every one of them, in a list that scrolls.)
        const all = !p.rules.usersCreate;
        return (
            <div className="pcu-tagsin" data-testid="pcu-tags-input">
                <div className="pcu-tagsin__box" onClick={() => this.input?.focus()}>
                    {p.tags.map((t) => (
                        <span key={t} className="pcu-tagchip pcu-tagchip--on" data-testid="pcu-tag-chosen">{t}
                            <button type="button" className="pcu-tagchip__x" aria-label={`Remove the tag ${t}`}
                                onClick={(e) => { e.stopPropagation(); p.onChange(removeTag(p.tags, t), p.draft); this.refocus(); }}>×</button></span>
                    ))}
                    <input ref={(el) => { this.input = el; }} className="pcu-tagsin__input" value={p.draft} data-testid="pcu-dialog-tags"
                        aria-label="Add a tag" placeholder={p.tags.length ? '' : p.rules.usersCreate ? 'Optional, such as Line 1' : 'Pick a tag'}
                        onChange={(e) => {
                            const v = e.target.value;
                            // (A comma typed while an input method composes is the composition's, not a tag's end.)
                            if (endsTags(v, composing(e.nativeEvent as InputEvent))) this.add(v);
                            else {
                                this.setState({ refused: null });
                                p.onChange(p.tags, v);
                            }
                        }}
                        onCompositionEnd={(e) => {
                            // (A comma the composition put in ends a tag once it is committed, not at the next key.)
                            const v = e.currentTarget.value;
                            if (endsTags(v, false)) this.add(v);
                        }}
                        onKeyDown={(e) => {
                            // (Enter or Backspace while an input method composes belongs to the composition.)
                            if (composing(e.nativeEvent)) return;
                            if (e.key === 'Enter' && p.draft.trim()) {
                                e.preventDefault();
                                // (Without tags of their own, Enter takes the suggestion typed, else the first.)
                                const pick = p.rules.usersCreate ? undefined : enterPick(p.draft, offered);
                                if (pick === undefined) this.add(p.draft);
                                else this.pick(pick);
                            } else if (e.key === 'Backspace' && !p.draft && p.tags.length) {
                                p.onChange(removeLast(p.tags), '');
                            }
                        }} />
                </div>
                {offered.length > 0 && (
                    <div className={`pcu-chips${all ? ' pcu-chips--all' : ''}`} role="group"
                        aria-label={all ? "This configuration's tags" : 'Suggested tags'} data-testid="pcu-tag-suggestions">
                        {offered.map((t) => (
                            // (A mouse press keeps the input's focus: the suggestion is added, the input stays.)
                            <button key={t} type="button" className="pcu-chip" data-testid="pcu-tag-suggestion"
                                onMouseDown={(e) => e.preventDefault()} onClick={() => { this.pick(t); this.refocus(); }}>+ {t}</button>
                        ))}
                    </div>
                )}
                {more > 0 && <p className="pcu-muted pcu-small" data-testid="pcu-tag-more">
                    {more.toLocaleString('en')} more: type to find them</p>}
                {(this.state.refused ?? p.refused) && <p className="pcu-error pcu-small" role="alert" data-testid="pcu-tag-refused">
                    {this.state.refused ?? p.refused}</p>}
                {!p.rules.usersCreate && <p className="pcu-muted pcu-small" data-testid="pcu-tags-only-offered">
                    This configuration keeps charts to its own tags: pick from those.</p>}
            </div>
        );
    }
}
