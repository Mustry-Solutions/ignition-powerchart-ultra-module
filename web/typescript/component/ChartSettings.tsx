import * as React from 'react';
import { Translation } from './translation';
import { COMPARE_LABEL } from '../chart/compare';
import { EditorBox } from '../chart/editor';
import { plotChoice } from '../chart/layout';
import { CompareOffset, MarkerMode, MAX_COMPARISONS } from '../chart/state';
import { EditorSheet, SheetSection } from './Sheet';
import { PlotLayout, VIEW_LABEL, ViewChoice } from './Toolbar';

export interface ChartSettingsProps extends ViewChoice {
    box: EditorBox;
    plots: PlotLayout;
    /** Why the chart shows a plot per unit although one plot was asked for. */
    autoStacked?: 'narrow' | 'many';
    markers: MarkerMode;
    band: boolean;
    notes: boolean;
    alarms: boolean;
    alarmsAvailable: boolean;
    multiPin: boolean;
    /** The legend says each pen's load times. */
    loadTimes: boolean;
    onLoadTimes(on: boolean): void;
    compare: CompareOffset | null;
    compareCount: number;
    /** Comparisons from other times (typed or from the view). */
    otherCount: number;
    onPlots(layout: PlotLayout): void;
    onMarkers(m: MarkerMode): void;
    onBand(on: boolean): void;
    onNotes(on: boolean): void;
    onAlarms(on: boolean): void;
    onMultiPin(on: boolean): void;
    onCompare(c: CompareOffset | null): void;
    onOtherTimes(): void;
    onClose(): void;
}

const PLOTS: Array<{ value: PlotLayout; label: string; help: string }> = [
    { value: 'single', label: 'One plot', help: 'Every pen together, an axis per unit' },
    { value: 'unit', label: 'A plot per unit', help: 'Pens of the same unit share a plot' },
    { value: 'pen', label: 'A plot per pen', help: 'Each pen in a plot of its own' },
    { value: 'custom', label: 'As set per pen', help: 'The plot picked in each pen\'s settings' }
];

const MARKERS: Array<{ value: MarkerMode; label: string }> = [
    { value: 'auto', label: 'When the points are sparse' }, { value: 'on', label: 'Always' }, { value: 'off', label: 'Never' }
];

/**
 * How the whole chart is drawn, in one place: what the Plots and View menus set one click at a
 * time (plots, data point markers, the min/max band, notes and alarms, comparisons, traces).
 * The time range, zoom and the saved chart's actions keep their own controls. Every change
 * applies at once.
 */
export class ChartSettings extends React.Component<ChartSettingsProps> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    render() {
        const t = this.context;
        const p = this.props;
        const shown: PlotLayout = p.autoStacked ? 'unit' : p.plots;
        const choice = plotChoice(p.autoStacked);
        const radio = <T extends string>(name: string, value: T, checked: boolean, onPick: (v: T) => void, label: React.ReactNode,
            opts: { help?: string; disabled?: boolean; testId?: string } = {}) => (
            <label key={value} className={`pcu-choice${checked ? ' pcu-choice--on' : ''}${opts.disabled ? ' pcu-choice--off' : ''}`}>
                <input type="radio" name={name} checked={checked} disabled={opts.disabled} data-testid={opts.testId} onChange={() => onPick(value)} />
                <span className="pcu-choice__text">{label}{opts.help && <span className="pcu-choice__help">{t(opts.help)}</span>}</span>
            </label>
        );
        const check = (checked: boolean, onSet: (on: boolean) => void, label: string, opts: { help?: string; disabled?: boolean; testId?: string } = {}) => (
            <label className={`pcu-choice${opts.disabled ? ' pcu-choice--off' : ''}`}>
                <input type="checkbox" checked={checked} disabled={opts.disabled} data-testid={opts.testId} onChange={(e) => onSet(e.target.checked)} />
                <span className="pcu-choice__text">{label}{opts.help && <span className="pcu-choice__help">{t(opts.help)}</span>}</span>
            </label>
        );
        const full = !p.compare && p.compareCount >= MAX_COMPARISONS;
        const conds = p.onView ? p.conditions ?? [] : [];
        const v = p.view ?? null;
        return (
            <EditorSheet title={t('Chart settings')} box={p.box} onClose={p.onClose} testId="pcu-settings"
                returnFocus={(opener) => opener ?? document.querySelector<HTMLElement>('[data-testid=pcu-view]')}
                footer={<>
                    <span className="pcu-muted pcu-small pcu-flush">{t('Changes show on the chart at once.')}</span>
                    <span className="pcu-spacer" />
                    <button type="button" className="pcu-btn pcu-btn--primary" data-testid="pcu-settings-done" onClick={p.onClose}>{t('Done')}</button>
                </>}>
                <SheetSection title={t('Plots')} testId="pcu-settings-plots">
                    <div className="pcu-choices" role="radiogroup" aria-label={t('Plots')}>
                        {PLOTS.filter((o) => o.value !== 'custom' || p.plots === 'custom').map((o) => radio('pcu-set-plots', o.value, shown === o.value, p.onPlots,
                            t(o.label), { help: o.help, testId: `pcu-settings-plots-${o.value}`, disabled: choice.singleDisabled && o.value === 'single' }))}
                    </div>
                    {/* (The same rule and words as the Plots menu.) */}
                    {choice.note && <p className="pcu-pened__help" data-testid="pcu-settings-plots-note">{t(choice.note)}</p>}
                </SheetSection>
                <SheetSection title={t('Compare with')}>
                    <div className="pcu-choices" role="radiogroup" aria-label={t('Compare with')}>
                        {radio<string>('pcu-set-compare', 'none', p.compareCount === 0 && v?.mode !== 'capsule', () => { p.onCompare(null); if (v?.mode === 'capsule') p.onView!(null); }, t('No comparison'),
                            { testId: 'pcu-settings-compare-none' })}
                        {(['day', 'week', 'year'] as CompareOffset[]).map((c) => radio('pcu-set-compare', c, p.compare === c && !v, () => p.onCompare(c),
                            t(COMPARE_LABEL[c]), { testId: `pcu-settings-compare-${c}`, disabled: full }))}
                        {conds.map((c) => radio('pcu-set-compare', `capsule:${c.id}`, v?.mode === 'capsule' && v.cond === c.id, () => p.onView!('capsule', c.id),
                            `${t(VIEW_LABEL.capsule)}: ${c.name}`, { help: 'Each capsule over the others, from its start', testId: 'pcu-settings-capsule' }))}
                    </div>
                    <button type="button" className="pcu-btn pcu-sheet__more" data-testid="pcu-settings-other" onClick={p.onOtherTimes}>
                        {t('Other times…')}{p.otherCount > 0 && <span className="pcu-menu__count">{p.otherCount}</span>}</button>
                </SheetSection>
                {conds.length > 0 && <SheetSection title={t('Time')}>
                    <div className="pcu-choices" role="radiogroup" aria-label={t('Time')}>
                        {radio<string>('pcu-set-time', 'continuous', !v || v.mode !== 'chain', () => v?.mode === 'chain' && p.onView!(null), t('Continuous'),
                            { testId: 'pcu-settings-continuous' })}
                        {conds.map((c) => radio('pcu-set-time', `chain:${c.id}`, v?.mode === 'chain' && v.cond === c.id, () => p.onView!('chain', c.id),
                            `${t(VIEW_LABEL.chain)}: ${c.name}`, { help: 'The capsules end to end, the time between them cut out', testId: 'pcu-settings-chain' }))}
                    </div>
                </SheetSection>}
                <SheetSection title={t('Data points')}>
                    <div className="pcu-choices" role="radiogroup" aria-label={t('Data point markers')}>
                        {MARKERS.map((m) => radio('pcu-set-markers', m.value, p.markers === m.value, p.onMarkers, t(m.label),
                            { testId: `pcu-settings-markers-${m.value}` }))}
                    </div>
                </SheetSection>
                <SheetSection title={t('Show')}>
                    <div className="pcu-choices">
                        {check(p.band, p.onBand, t('Min/max band'), { help: 'Where a long range is aggregated', testId: 'pcu-settings-band' })}
                        {check(p.notes, p.onNotes, t('Notes'), { help: 'The pens\' historian annotations, the chart\'s own and the view\'s', testId: 'pcu-settings-notes' })}
                        {check(p.alarms, p.onAlarms, t('Alarms'), { help: p.alarmsAvailable ? 'Alarm periods of the pens\' tags'
                            : 'No alarm journal is set in this configuration', disabled: !p.alarmsAvailable, testId: 'pcu-settings-alarms' })}
                        {check(p.loadTimes, p.onLoadTimes, t('Load times'), { help: 'Each pen\'s last read in the legend: the whole wait and the historian\'s query',
                            testId: 'pcu-settings-load-times' })}
                    </div>
                </SheetSection>
                <SheetSection title={t('Traces')}>
                    {check(p.multiPin, p.onMultiPin, t('A click adds a trace'), { help: 'Off: a click moves the trace (Alt-click adds one)',
                        testId: 'pcu-settings-multipin' })}
                </SheetSection>
            </EditorSheet>
        );
    }
}
