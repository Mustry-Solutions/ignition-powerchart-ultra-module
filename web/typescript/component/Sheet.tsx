import * as React from 'react';
import { Translation } from './translation';
import { watchCover } from './pageCover';
import { EditorBox, editorKey } from '../chart/editor';
import { openerNow, traps } from './focusTrap';

export interface SheetNav {
    /** Position of what is edited in its list, from 0. */
    index: number;
    count: number;
    /** What is stepped through, for the buttons' names ("pen"). */
    noun: string;
    onPrev(): void;
    onNext(): void;
}

interface SheetProps {
    title: string;
    box: EditorBox;
    onClose(): void;
    children: React.ReactNode;
    /** Under the title: what is edited (a pen's swatch, name and path). */
    head?: React.ReactNode;
    footer?: React.ReactNode;
    /** Previous and next (Alt+Up, Alt+Down) without closing. */
    nav?: SheetNav;
    testId?: string;
    /** On a phone, what the back button goes back to (the chart, or the editor this one was opened from). */
    backLabel?: string;
    /**
     * Where the focus goes when the sheet closes, given what opened it: by default that, else
     * the chart's first control. (A pen editor stepped to another pen gives it to that pen's row.)
     */
    returnFocus?(opener: HTMLElement | null): HTMLElement | null | undefined;
}

/** What Tab stops at in an element: nothing disabled or hidden, one radio per group. */
export function tabStops(box: HTMLElement | null): HTMLElement[] {
    if (!box) return [];
    return Array.from(box.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href], [tabindex="0"]'))
        .filter((x) => {
            const input = x as HTMLInputElement;
            if (input.disabled || x.offsetParent === null) return false;
            if (input.type === 'radio' && !input.checked) {
                const group = box.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${input.name}"]`);
                return !Array.from(group).some((r) => r.checked);
            }
            return true;
        });
}

/** The opener of an editor that just closed, for an editor that opens in its place. */
let handOff: HTMLElement | null = null;

const CHEVRON = (d: string) => (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
        <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);
const UP = CHEVRON('M4 10l4-4 4 4');
const DOWN = CHEVRON('M4 6l4 4 4-4');
const BACK = CHEVRON('M10 3.5L5.5 8l4.5 4.5');

/**
 * An editor: a sheet docked at the left of the chart on a desktop (the chart stays in view and
 * shows each change at once), the whole component on a phone, with a back button to the chart.
 * It is a modal dialog for the keyboard: the focus stays in it (Tab wraps), Escape closes it,
 * and the focus goes back to what opened it.
 */
export class EditorSheet extends React.Component<SheetProps> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    private box: HTMLDivElement | null = null;
    private opener: HTMLElement | null = null;
    private root: HTMLElement | null = null;
    private unwatch: () => void = () => undefined;

    componentDidMount(): void {
        // (One editor opened from another, such as a calculated pen's expression from its settings,
        // takes over the first one's opener: the focus goes back there in the end.)
        this.opener = openerNow(handOff);
        handOff = null;
        this.root = this.box?.closest<HTMLElement>('.pcu') ?? null;
        traps.push(this, this.root ?? document);
        // The first field (not the header's buttons): what one opens an editor for.
        const body = this.box?.querySelector<HTMLElement>('.pcu-sheet__body');
        (tabStops(body ?? null)[0] ?? tabStops(this.box)[0] ?? this.box)?.focus();
        document.addEventListener('focusin', this.keepFocus, true);
        // (Its footer rises above anything the page floats over the sheet's bottom edge.)
        this.unwatch = watchCover(() => this.box, () => this.box);
    }

    componentDidUpdate(): void {
        // A step to the last pen disables Next under the focus: it moves to Previous.
        // (A disabled button keeps the focus in name only: keys then go to the page.)
        const a = document.activeElement;
        if (!this.box || (a && a !== document.body && !(a as HTMLButtonElement).disabled)) return;
        // (Its neighbour takes it: Move up for Move down at the end of the list, Previous for Next.)
        const near = a && a !== document.body && this.box.contains(a) ? tabStops(a.parentElement)[0] : undefined;
        (near ?? tabStops(this.box.querySelector('.pcu-sheet__nav'))[0] ?? tabStops(this.box)[0])?.focus();
    }

    componentWillUnmount(): void {
        this.unwatch();
        document.removeEventListener('focusin', this.keepFocus, true);
        traps.remove(this);
        const opener = this.opener;
        handOff = opener;
        window.setTimeout(() => { if (handOff === opener) handOff = null; }, 0);
        const root = this.root;
        const pick = this.props.returnFocus;
        // (After the chart has drawn without the sheet: the side panel it hid is back.)
        window.setTimeout(() => {
            // (Unless something else took it meanwhile.)
            const a = document.activeElement;
            if (a && a !== document.body) return;
            const chosen = pick ? pick(opener) : undefined;
            const back = (chosen && document.contains(chosen) ? chosen : null)
                ?? (opener && document.contains(opener) && opener.offsetParent !== null ? opener : null)
                ?? root?.querySelector<HTMLElement>('.pcu-toolbar button:not(:disabled)') ?? null;
            back?.focus();
        }, 0);
    }

    /**
     * Focus that lands elsewhere in the chart (a click on the legend, the plot) is brought back
     * in. Another chart on the page keeps its own, and a dialog over the sheet, such as a
     * confirmation, keeps the focus while it is open.
     */
    private keepFocus = (e: FocusEvent) => {
        const t = e.target;
        if (!this.box || !(t instanceof Node)) return;
        if (!traps.pulls(this, { inScope: (this.root ?? document.body).contains(t), inItem: this.box.contains(t) })) return;
        (tabStops(this.box.querySelector('.pcu-sheet__body'))[0] ?? tabStops(this.box)[0])?.focus();
    };

    private onKey = (e: React.KeyboardEvent) => {
        const action = editorKey(e, (e.target as HTMLElement).tagName);
        if (action === 'close') {
            // (A select's open list closes first; its own Escape never reaches here.)
            e.stopPropagation();
            this.props.onClose();
            return;
        }
        const nav = this.props.nav;
        if (nav && action) {
            e.preventDefault();
            if (action === 'prev' && nav.index > 0) nav.onPrev();
            if (action === 'next' && nav.index < nav.count - 1) nav.onNext();
            return;
        }
        if (e.key !== 'Tab' || !this.box) return;
        const items = tabStops(this.box);
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
        else if (!e.shiftKey && (i === items.length - 1 || i < 0)) { e.preventDefault(); items[0].focus(); }
    };

    render() {
        const t = this.context;
        const { title, box, nav, head, footer, testId } = this.props;
        const phone = box.placement === 'takeover';
        const previous = nav && t(`Previous ${nav.noun}`);
        const next = nav && t(`Next ${nav.noun}`);
        const navButtons = nav && nav.count > 1 && (
            <span className="pcu-sheet__nav" role="group" aria-label={t(`Other ${nav.noun}s`)}>
                <button type="button" className="pcu-icon pcu-sheet__step" disabled={nav.index <= 0} data-testid="pcu-sheet-prev"
                    aria-label={previous} title={`${previous} (Alt+↑)`} onClick={nav.onPrev}>{UP}</button>
                <span className="pcu-sheet__count" data-testid="pcu-sheet-count" aria-live="polite">{t('{0} of {1}', nav.index + 1, nav.count)}</span>
                <button type="button" className="pcu-icon pcu-sheet__step" disabled={nav.index >= nav.count - 1} data-testid="pcu-sheet-next"
                    aria-label={next} title={`${next} (Alt+↓)`} onClick={nav.onNext}>{DOWN}</button>
            </span>
        );
        return (
            <div className={`pcu-sheet pcu-sheet--${box.placement}`} role="dialog" aria-modal="true" aria-label={title}
                data-testid={testId} data-placement={box.placement} style={phone || box.placement === 'below' ? undefined : { width: box.width }}
                ref={(el) => { this.box = el; }} tabIndex={-1} onKeyDown={this.onKey}>
                <div className="pcu-sheet__top">
                    {phone && (
                        <button type="button" className="pcu-btn pcu-sheet__back" data-testid="pcu-sheet-back" onClick={this.props.onClose}
                            aria-label={t(`Back to the ${(this.props.backLabel ?? 'Chart').toLowerCase()}`)}>
                            {BACK}<span>{t(this.props.backLabel ?? 'Chart')}</span></button>
                    )}
                    <h3 className="pcu-sheet__title">{title}</h3>
                    {navButtons}
                    {!phone && (
                        <button type="button" className="pcu-icon pcu-sheet__close" aria-label={t('Close')} title={`${t('Close')} (Esc)`}
                            data-testid="pcu-sheet-close" onClick={this.props.onClose}>×</button>
                    )}
                </div>
                {head && <div className="pcu-sheet__head">{head}</div>}
                <div className="pcu-sheet__body">{this.props.children}</div>
                {footer && <div className="pcu-sheet__footer">{footer}</div>}
            </div>
        );
    }
}

/** A titled part of an editor. */
export function SheetSection(props: { title: string; children: React.ReactNode; testId?: string; aside?: React.ReactNode }) {
    return (
        <section className="pcu-sheet__section" data-testid={props.testId} aria-label={props.title}>
            <h4 className="pcu-h pcu-sheet__h">{props.title}{props.aside && <span className="pcu-sheet__aside">{props.aside}</span>}</h4>
            {props.children}
        </section>
    );
}
