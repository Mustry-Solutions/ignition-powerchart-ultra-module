/**
 * The tags input of the Save, Save a copy and Rename dialogs: the chart's tags as chips (× takes one
 * off), an input where typing then Enter or a comma adds a tag and Backspace in an empty input takes
 * the last off, and suggestions under it (the configuration's tags first, then those used in the
 * list), and in Rename the chart's own tags not on it now under "This chart's tags", so one taken off can
 * be put back whatever it holds. When users may not make tags it adds only the configuration's (and the
 * chart's own), lists every one and says so (none offered and none the chart carries: no input, and a line
 * saying there are none to pick). The tags to pick are one tab stop over both groups, the first again once
 * the text typed changes: the arrow keys, Home and End move between them, Enter or Space picks and keeps the
 * focus on the next one, or on the input when the pick took a text typed away. The rules are
 * `chart/tagInput.ts`'.
 */
import * as React from 'react';
import { english, Translation } from './translation';
import {
    addTag, addTags, chartsOwn, composing, endsTags, enterPick, noTagsToPick, offerStep, removeLast, removeTag, tagOffers, TagRules
} from '../chart/tagInput';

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
    /** The tag to pick that holds the list's one tab stop. */
    active: number;
}

export class TagsInput extends React.Component<TagsInputProps, State> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    state: State = { refused: null, active: 0 };
    private input: HTMLInputElement | null = null;
    /** The whole input, which takes the focus back when there is no text input (no tags to pick). */
    private root: HTMLDivElement | null = null;
    private offers: (HTMLButtonElement | null)[] = [];
    /** How many tags to pick the last render showed. */
    private shown = 0;
    /** The place of a tag picked from the keyboard, whose focus goes to the one there once drawn (`componentDidUpdate`). */
    private pickedAt: number | null = null;

    componentDidUpdate(prev: TagsInputProps) {
        if (this.pickedAt !== null) {
            const at = this.pickedAt;
            this.pickedAt = null;
            // (The next one takes the place of the one picked: the focus stays in the list, on the input once it is empty.)
            if (this.shown > 0) {
                const to = Math.min(at, this.shown - 1);
                this.setState({ active: to });
                this.offers[to]?.focus();
            } else {
                this.refocus();
            }
        } else if (prev.draft !== this.props.draft && this.state.active !== 0) {
            // (Another text typed: the tab stop back on the first tag to pick, as the list is another.)
            this.setState({ active: 0 });
        }
    }

    /** A key on the tag to pick at {@code i} of {@code count}: the tab stop and the focus moved to the next one. */
    private step(e: React.KeyboardEvent, i: number, count: number) {
        const to = offerStep(i, count, e.key);
        if (to === null) return;
        e.preventDefault();
        this.setState({ active: to });
        this.offers[to]?.focus();
    }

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
     * The focus back on the tags input (without one, on the whole): a suggestion picked or a tag removed from the
     * keyboard takes away the button that had it, and a focus left on nothing would keep Escape from the dialog.
     */
    private refocus() {
        (this.input ?? this.root)?.focus();
    }

    render() {
        const tr = this.context ?? english;
        const p = this.props;
        const { shown: offered, more } = tagOffers(p.tags, p.draft, p.rules, p.used);
        // (Users kept to the configuration's tags see every one of them, in a list that scrolls.)
        const all = !p.rules.usersCreate;
        const none = noTagsToPick(p.rules);
        const active = Math.min(this.state.active, Math.max(0, offered.length - 1));
        this.shown = offered.length;
        return (
            <div className="pcu-tagsin" data-testid="pcu-tags-input" ref={(el) => { this.root = el; }}
                tabIndex={none ? -1 : undefined}>
                {(!none || p.tags.length > 0) && <div className="pcu-tagsin__box" onClick={() => this.input?.focus()}>
                    {p.tags.map((t) => (
                        <span key={t} className="pcu-tagchip pcu-tagchip--on" data-testid="pcu-tag-chosen">{t}
                            <button type="button" className="pcu-tagchip__x" aria-label={tr('Remove the tag {0}', t)}
                                onClick={(e) => { e.stopPropagation(); p.onChange(removeTag(p.tags, t), p.draft); this.refocus(); }}>×</button></span>
                    ))}
                    {!none && <input ref={(el) => { this.input = el; }} className="pcu-tagsin__input" value={p.draft} data-testid="pcu-dialog-tags"
                        aria-label={tr('Add a tag')} placeholder={p.tags.length ? '' : p.rules.usersCreate ? tr('Optional, such as Line 1') : tr('Pick a tag')}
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
                        }} />}
                </div>}
                {[false, true].map((own) => {
                    // (Two groups, the chart's own tags last, under one tab stop: `i` counts over both.)
                    const items = offered.map((t, i) => ({ t, i })).filter((x) => chartsOwn(x.t, p.rules) === own);
                    if (items.length === 0) return null;
                    return (<React.Fragment key={own ? 'own' : 'offered'}>
                        {/* (The chart's own tags under a small heading of their own, the group's name as seen; read once, as
                            the group's name.) */}
                        {own && <p className="pcu-muted pcu-small pcu-tags__head" aria-hidden="true" data-testid="pcu-tag-own-head">
                            {tr('This chart\'s tags')}</p>}
                        <div className={`pcu-chips${all && !own ? ' pcu-chips--all' : ''}${own ? ' pcu-chips--own' : ''}`} role="group"
                            aria-label={tr(own ? "This chart's tags" : all ? "This configuration's tags" : 'Suggested tags')}
                            data-testid={own ? 'pcu-tag-own' : 'pcu-tag-suggestions'}>
                            {items.map(({ t, i }) => (
                                // (A mouse press keeps the input's focus: the suggestion is added, the input stays. One tab
                                // stop for them all; the arrow keys, Home and End move it, Enter or Space picks.)
                                <button key={t} ref={(el) => { this.offers[i] = el; }} type="button" className="pcu-chip"
                                    data-testid="pcu-tag-suggestion" tabIndex={i === active ? 0 : -1}
                                    onKeyDown={(e) => this.step(e, i, offered.length)}
                                    onFocus={() => { if (i !== this.state.active) this.setState({ active: i }); }}
                                    onMouseDown={(e) => e.preventDefault()} onClick={(e) => {
                                        // (From the keyboard, a click of no press, `detail` 0: the focus kept in the list
                                        // on the next one, unless the pick took a text typed away, which made the list
                                        // another: then on the input. From a mouse, whose press kept the focus on the
                                        // input: there.)
                                        const inList = e.detail === 0 && !p.draft;
                                        this.pick(t);
                                        if (inList) this.pickedAt = i;
                                        else this.refocus();
                                    }}>+ {t}</button>
                            ))}
                        </div>
                        {/* (How many more suggestions typing finds, under the suggestions, above the chart's own.) */}
                        {!own && more > 0 && <p className="pcu-muted pcu-small" data-testid="pcu-tag-more">
                            {more.toLocaleString('en')}{' ' + tr('more: type to find them')}</p>}
                    </React.Fragment>);
                })}
                {/* (Without an input, no refusal of a text typed in it.) */}
                {!none && (this.state.refused ?? p.refused) && <p className="pcu-error pcu-small" role="alert" data-testid="pcu-tag-refused">
                    {this.state.refused ?? p.refused}</p>}
                {none ? <p className="pcu-muted pcu-small" data-testid="pcu-tags-none">
                    {tr('This configuration offers no tags to pick.')}</p>
                    : !p.rules.usersCreate && <p className="pcu-muted pcu-small" data-testid="pcu-tags-only-offered">
                        {p.rules.offered.length > 0 ? tr('This configuration keeps charts to its own tags: pick from those.')
                            : tr('This configuration offers no tags: this chart can keep only its own.')}</p>}
            </div>
        );
    }
}
