import * as React from 'react';
import { Actions } from '../chart/actions';
import { COMPARE_LABEL } from '../chart/compare';
import { formatInput, fromInputValue } from '../chart/format';
import { CompareOffset, MarkerMode } from '../chart/state';
import { formatSpan, Preset } from '../chart/timeModel';

export interface ToolbarProps {
    title: string;
    saved: boolean;
    changed: boolean;
    owner: string | null;
    visibility: string | null;
    actions: Actions;
    readOnly: boolean;
    start: number;
    end: number;
    live: boolean;
    spanLock: boolean;
    stacked: boolean;
    /** Stacked by the chart itself: too narrow for its unit axes side by side. */
    autoStacked?: boolean;
    compare: CompareOffset | null;
    markers: MarkerMode;
    band: boolean;
    alarms: boolean;
    alarmsAvailable: boolean;
    panMode: boolean;
    noteMode: boolean;
    canBack: boolean;
    tz: string;
    presets: Preset[];
    loading: boolean;
    panelOpen: boolean;
    exporting: boolean;
    onPreset(span: number): void;
    onStart(t: number): void;
    onEnd(t: number): void;
    onLive(live: boolean): void;
    onNow(): void;
    onSpanLock(on: boolean): void;
    onBack(): void;
    onReset(): void;
    onPanMode(on: boolean): void;
    onStacked(on: boolean): void;
    onCompare(c: CompareOffset | null): void;
    onMarkers(m: MarkerMode): void;
    onBand(on: boolean): void;
    onAlarms(on: boolean): void;
    onNoteMode(on: boolean): void;
    onExport(kind: 'csv' | 'xlsx'): void;
    onPanel(): void;
    onNew(): void;
    onSave(): void;
    onSaveCopy(): void;
    onRename(): void;
    onShare(): void;
    onRevert(): void;
    onDelete(): void;
}

interface State {
    menu: 'export' | 'view' | null;
    startText: string | null;
    endText: string | null;
}

const VIS_LABEL: Record<string, string> = { private: 'Private', everyone: 'Shared with everyone', roles: 'Shared with roles' };

/** The chart's toolbar: title and chart actions, the time model, and view switches. */
export class Toolbar extends React.Component<ToolbarProps, State> {
    state: State = { menu: null, startText: null, endText: null };

    private toggle(menu: State['menu']) {
        this.setState({ menu: this.state.menu === menu ? null : menu });
    }

    private commit(edge: 'start' | 'end') {
        const text = edge === 'start' ? this.state.startText : this.state.endText;
        if (text !== null) {
            const t = fromInputValue(text, this.props.tz);
            if (t !== null) {
                if (edge === 'start') this.props.onStart(t);
                else this.props.onEnd(t);
            }
        }
        if (edge === 'start') this.setState({ startText: null });
        else this.setState({ endText: null });
    }

    private invalid(text: string | null): boolean {
        return text !== null && fromInputValue(text, this.props.tz) === null;
    }

    private button(label: string, onClick: () => void, opts: { active?: boolean; disabled?: boolean; title?: string;
        testId?: string; primary?: boolean } = {}) {
        return (
            <button type="button" className={`pcu-btn${opts.active ? ' pcu-btn--on' : ''}${opts.primary ? ' pcu-btn--primary' : ''}`}
                aria-pressed={opts.active === undefined ? undefined : opts.active} disabled={opts.disabled}
                title={opts.title ?? label} data-testid={opts.testId} onClick={onClick}>{label}</button>
        );
    }

    render() {
        const p = this.props;
        const a = p.actions;
        const span = p.end - p.start;
        const startValue = this.state.startText ?? formatInput(p.start, p.tz);
        const endValue = this.state.endText ?? formatInput(p.end, p.tz);
        return (
            <div className="pcu-toolbar">
                <div className="pcu-toolbar__row">
                    {this.button(p.panelOpen ? '◧' : '☰', p.onPanel, { title: p.panelOpen ? 'Hide the side panel' : 'Show the side panel',
                        testId: 'pcu-panel-toggle' })}
                    <div className="pcu-title" data-testid="pcu-title">
                        <span className="pcu-title__text">{p.title}</span>
                        {p.changed && <span className="pcu-badge" data-testid="pcu-changed" title="The chart on screen differs from the saved one">Changed</span>}
                        {p.visibility && <span className="pcu-title__meta">{VIS_LABEL[p.visibility] ?? p.visibility}{p.owner ? ` · ${p.owner}` : ''}</span>}
                    </div>
                    {!p.readOnly && (
                        <div className="pcu-group" role="group" aria-label="Chart">
                            {this.button('New', p.onNew, { title: 'Start a new chart', testId: 'pcu-new' })}
                            {(a.save || !p.saved) && this.button('Save', p.onSave, { disabled: !a.save, primary: a.save,
                                title: a.save ? 'Save the chart' : a.saveHint || 'Nothing to save', testId: 'pcu-save' })}
                            {p.saved && this.button('Save a copy', p.onSaveCopy, { disabled: !a.saveCopy, testId: 'pcu-save-copy',
                                title: a.saveCopy ? 'Save as a new chart of your own' : a.saveHint })}
                            {p.saved && a.rename && this.button('Rename', p.onRename, { testId: 'pcu-rename' })}
                            {p.saved && a.share && this.button('Share', p.onShare, { testId: 'pcu-share' })}
                            {p.saved && this.button('Revert', p.onRevert, { disabled: !a.revert, testId: 'pcu-revert',
                                title: 'Go back to the saved chart' })}
                            {p.saved && a.remove && this.button('Delete', p.onDelete, { testId: 'pcu-delete' })}
                        </div>
                    )}
                    <div className="pcu-spacer" />
                    {this.button('Stack', () => p.onStacked(!p.stacked), p.autoStacked
                        ? { active: true, disabled: true, title: 'Stacked: the chart is too narrow for its unit axes side by side', testId: 'pcu-stack' }
                        : { active: p.stacked, title: 'Each unit in its own plot', testId: 'pcu-stack' })}
                    {!p.readOnly && this.button('Note', () => p.onNoteMode(!p.noteMode), { active: p.noteMode,
                        title: p.noteMode ? 'Click the chart where the note goes' : 'Add a note to the chart', testId: 'pcu-note' })}
                    <div className="pcu-menu">
                        {this.button('View ▾', () => this.toggle('view'), { testId: 'pcu-view' })}
                        {this.state.menu === 'view' && (
                            <div className="pcu-menu__list pcu-menu__list--right" role="menu">
                                <div className="pcu-menu__head">Compare with</div>
                                {([null, 'day', 'week', 'year'] as Array<CompareOffset | null>).map((c) => (
                                    <button key={c ?? 'none'} type="button" role="menuitemradio" aria-checked={p.compare === c}
                                        data-testid={`pcu-compare-${c ?? 'none'}`}
                                        onClick={() => { this.setState({ menu: null }); p.onCompare(c); }}>
                                        {p.compare === c ? '✓ ' : ''}{c ? COMPARE_LABEL[c] : 'No comparison'}
                                    </button>
                                ))}
                                <div className="pcu-menu__head">Data points</div>
                                {(['auto', 'on', 'off'] as MarkerMode[]).map((m) => (
                                    <button key={m} type="button" role="menuitemradio" aria-checked={p.markers === m}
                                        onClick={() => { this.setState({ menu: null }); p.onMarkers(m); }}>
                                        {p.markers === m ? '✓ ' : ''}{m === 'auto' ? 'Markers when sparse' : m === 'on' ? 'Always markers' : 'No markers'}
                                    </button>
                                ))}
                                <div className="pcu-menu__head">Show</div>
                                <button type="button" role="menuitemcheckbox" aria-checked={p.band}
                                    onClick={() => { this.setState({ menu: null }); p.onBand(!p.band); }}>
                                    {p.band ? '✓ ' : ''}Min/max band
                                </button>
                                <button type="button" role="menuitemcheckbox" aria-checked={p.alarms} disabled={!p.alarmsAvailable}
                                    data-testid="pcu-alarms" title={p.alarmsAvailable ? '' : 'No alarm journal is set in this configuration'}
                                    onClick={() => { this.setState({ menu: null }); p.onAlarms(!p.alarms); }}>
                                    {p.alarms ? '✓ ' : ''}Alarms
                                </button>
                            </div>
                        )}
                    </div>
                    {p.loading && <span className="pcu-loading" data-testid="pcu-loading" role="status">Loading…</span>}
                    <div className="pcu-menu">
                        {this.button('Export', () => this.toggle('export'), { disabled: p.exporting, testId: 'pcu-export',
                            title: 'Download every stored point in the range' })}
                        {this.state.menu === 'export' && (
                            <div className="pcu-menu__list" role="menu">
                                <button type="button" role="menuitem" data-testid="pcu-export-csv"
                                    onClick={() => { this.setState({ menu: null }); p.onExport('csv'); }}>CSV (.csv)</button>
                                <button type="button" role="menuitem" data-testid="pcu-export-xlsx"
                                    onClick={() => { this.setState({ menu: null }); p.onExport('xlsx'); }}>Excel (.xlsx)</button>
                            </div>
                        )}
                    </div>
                </div>
                <div className="pcu-toolbar__row pcu-toolbar__row--time">
                    <div className="pcu-group" role="group" aria-label="Span">
                        {p.presets.map((pr) => this.button(pr.label, () => p.onPreset(pr.span), {
                            active: Math.abs(span - pr.span) < 1000, title: `Show ${formatSpan(pr.span)}`, testId: `pcu-preset-${pr.label}`
                        }))}
                    </div>
                    <label className="pcu-field">
                        <span className="pcu-field__label">From</span>
                        <input type="text" className={this.invalid(this.state.startText) ? 'pcu-invalid' : ''} value={startValue}
                            data-testid="pcu-start" size={17} spellCheck={false} placeholder="YYYY-MM-DD HH:mm:ss"
                            title={`Start, ${p.tz}, 24-hour clock`}
                            onChange={(e) => this.setState({ startText: e.target.value })}
                            onBlur={() => this.commit('start')}
                            onKeyDown={(e) => { if (e.key === 'Enter') this.commit('start'); }} />
                    </label>
                    <label className="pcu-field">
                        <span className="pcu-field__label">To</span>
                        <input type="text" className={this.invalid(this.state.endText) ? 'pcu-invalid' : ''} value={endValue}
                            data-testid="pcu-end" disabled={p.live} size={17} spellCheck={false} placeholder="YYYY-MM-DD HH:mm:ss"
                            title={p.live ? 'Following now: stop Live to set the end' : `End, ${p.tz}, 24-hour clock`}
                            onChange={(e) => this.setState({ endText: e.target.value })}
                            onBlur={() => this.commit('end')}
                            onKeyDown={(e) => { if (e.key === 'Enter') this.commit('end'); }} />
                    </label>
                    <span className="pcu-span" title="Visible span">{formatSpan(span)}</span>
                    {this.button(p.spanLock ? '🔒 Span' : '🔓 Span', () => p.onSpanLock(!p.spanLock), { active: p.spanLock,
                        title: p.spanLock ? 'Span locked: moving keeps the span' : 'Lock the span', testId: 'pcu-spanlock' })}
                    {this.button('Go to now', p.onNow, { title: 'Jump to the present and follow it', testId: 'pcu-now' })}
                    {this.button(p.live ? '● Live' : '○ Live', () => p.onLive(!p.live), { active: p.live,
                        title: p.live ? 'Following now: click to stop' : 'Follow the current time', testId: 'pcu-live' })}
                    <div className="pcu-group" role="group" aria-label="Zoom">
                        {this.button('Back', p.onBack, { disabled: !p.canBack, title: 'Previous zoom (double-click the plot)', testId: 'pcu-back' })}
                        {this.button('Reset', p.onReset, { title: 'Back to the first range', testId: 'pcu-reset' })}
                        {this.button(p.panMode ? '✋ Pan' : '⬚ Zoom', () => p.onPanMode(!p.panMode), { active: p.panMode,
                            title: p.panMode ? 'Drag pans the time (Shift-drag box zooms)' : 'Drag box zooms (Shift-drag pans)', testId: 'pcu-panmode' })}
                    </div>
                </div>
            </div>
        );
    }
}
