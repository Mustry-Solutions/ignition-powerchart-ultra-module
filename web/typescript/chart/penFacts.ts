/**
 * What a chart knows of each pen beyond its own settings: its name, unit, number format, whether
 * it is a step lane, its states and their colours, how it is drawn, whether it is read as bars per
 * period, and the limits its source offers. A pen's own setting comes first, then what its tag's
 * info says (as the gateway read it) or its binding. The facts it is worked out from are handed in
 * (PenFactsInput), so the rules are tested on their own. Pure.
 */
import { BoundPenDef } from './boundPens';
import { barUnit } from './bars';
import { parseStateColors } from './discrete';
import { inheritsLevels, LimitLevel, limitsApply, LimitSource, resolveLimits, ResolvedLimits } from './limits';
import { PenState, PenStyle } from './state';

/** A tag as the gateway describes it (tag info, a tag in the tree). */
export interface TagNodeInfo {
    path: string;
    name: string;
    friendlyName: string;
    description?: string;
    unit: string;
    format: string;
    dataType: string;
    discrete: boolean;
    history: boolean;
    historyProvider: string;
    /**
     * Whether its history holds each value until the next (deadband style Discrete, or Auto on a type
     * that is not a float, as Ignition decides it): a new pen of it starts as a step line (showAs.defaultLine).
     */
    historyDiscrete?: boolean;
    /** Its engineering range (EngLow, EngHigh), when the high is above the low. */
    eng?: { low: number; high: number };
    /** The limits its alarms give (the gateway's TagLimits), by level. */
    limits?: Partial<Record<'hihi' | 'hi' | 'lo' | 'lolo', { value: number; alarm: string }>>;
}

/** A tag's limits as read for the chart: the levels its alarms give, its engineering range, whether it has more alarms than were read. */
export interface TagLimitsRead {
    levels: TagNodeInfo['limits'];
    eng?: { low: number; high: number };
    truncated?: boolean;
}

/** What the facts of a chart's pens are worked out from. */
export interface PenFactsInput {
    /** Tag info by lower-case path, as read (or why it could not be). */
    tagInfo: Record<string, TagNodeInfo | { error: string }>;
    /** Tags' limits as last read, by lower-case path. */
    tagLimits: Record<string, TagLimitsRead>;
    /** The bound pens of props.boundPens. */
    bound: BoundPenDef[];
    /** The chart's time zone: bars per period are read for it. */
    tz: string;
    /** The configuration's state colours, as "Cleaning = #2f6fb0" lines. */
    stateColors: string[];
}

export class PenFacts {
    private configColors: Record<string, string> | null = null;

    constructor(readonly input: PenFactsInput) {}

    /** A tag pen's tag info, when it was read. */
    info(p: PenState): TagNodeInfo | undefined {
        if (p.kind !== 'tag' || !p.path) return undefined;
        const i = this.input.tagInfo[p.path.toLowerCase()];
        return i && !('error' in i) ? i : undefined;
    }

    /** Why a tag pen's tag info could not be read, if so. */
    infoError(p: PenState): string | undefined {
        const i = p.kind === 'tag' && p.path ? this.input.tagInfo[p.path.toLowerCase()] : undefined;
        return i && 'error' in i ? i.error : undefined;
    }

    /** A bound pen's binding (undefined: none in props.boundPens, or not a bound pen). */
    binding(p: PenState): BoundPenDef | undefined {
        return p.kind === 'bound' ? this.input.bound.find((b) => b.id === p.ref) : undefined;
    }

    name(p: PenState): string {
        if (p.name) return p.name;
        if (p.kind === 'tag') return this.info(p)?.friendlyName || (p.path ?? '').split('/').pop() || p.path || p.id;
        if (p.kind === 'bound') return this.binding(p)?.name ?? p.ref ?? p.id;
        return p.expr ?? p.id;
    }

    unit(p: PenState): string {
        if (p.unit !== undefined) return p.unit;
        if (p.kind === 'tag') return this.info(p)?.unit ?? '';
        if (p.kind === 'bound') return this.binding(p)?.unit ?? '';
        return '';
    }

    /**
     * The unit of what the chart shows of a pen: its own, except for bars per period whose values
     * have none (a count, a rate added up; see barUnit).
     */
    shownUnit(p: PenState): string {
        const unit = this.unit(p);
        return p.bars && this.barsKey(p) ? barUnit(unit, p.bars.value) : unit;
    }

    format(p: PenState): string {
        if (p.format) return p.format;
        if (p.kind === 'tag') return this.info(p)?.format ?? '';
        if (p.kind === 'bound') return this.binding(p)?.format ?? '';
        return '';
    }

    /** Drawn as a step lane (booleans, states, text). */
    discrete(p: PenState): boolean {
        if (p.discrete !== undefined) return p.discrete;
        if (p.kind === 'tag') return this.info(p)?.discrete ?? false;
        if (p.kind === 'bound') return this.binding(p)?.discrete ?? false;
        return false;
    }

    /** A lane's text per value: a binding's states, False and True for a Boolean tag. */
    states(p: PenState): Record<string, string> | undefined {
        if (p.kind === 'bound') {
            const s = this.binding(p)?.states;
            return s && Object.keys(s).length ? s : undefined;
        }
        if (p.kind === 'tag' && this.info(p)?.dataType.startsWith('Boolean')) return { 0: 'False', 1: 'True' };
        return undefined;
    }

    /** How a numeric pen is drawn: as set on the chart, else as its binding asks, else a line. */
    style(p: PenState): PenStyle {
        if (p.style) return p.style;
        if (p.kind === 'bound') return this.binding(p)?.style ?? 'line';
        return 'line';
    }

    /**
     * The colours of a pen's states by layer, the strongest first: the binding's, the chart's for
     * this pen, the configuration's. A state takes the colour of the first layer that names it, by
     * value or label (colorFor), so a gateway entry "Cleaning" never wins over the chart's
     * "cleaning", nor one keyed by 2 over a binding's keyed by the label of 2. (Undefined when none
     * is set: automatic colours.)
     */
    stateColors(p: PenState): Array<Record<string, string>> | undefined {
        this.configColors ??= parseStateColors(this.input.stateColors.join('\n'));
        const layers = [p.kind === 'bound' ? this.binding(p)?.stateColors : undefined, p.stateColors, this.configColors]
            .filter((l): l is Record<string, string> => !!l && Object.keys(l).length > 0);
        return layers.length ? layers : undefined;
    }

    /** A tag pen shown as one bar per period: what its bars are read for (else null). */
    barsKey(p: PenState): string | null {
        if (p.kind !== 'tag' || !p.path || !p.bars || this.style(p) !== 'bar' || this.discrete(p)) return null;
        return JSON.stringify([p.path, p.bars, this.input.tz]);
    }

    /** The limits a pen's source offers: its tag's alarm setpoints and engineering range, or its binding's. */
    limitSource(p: PenState): LimitSource | undefined {
        if (p.kind === 'bound') return this.binding(p)?.limits;
        if (p.kind !== 'tag' || !p.path) return undefined;
        const raw = this.input.tagInfo[p.path.toLowerCase()];
        // (A tag that could not be read offers nothing; one whose limits are not read yet is still undefined.)
        if (raw && 'error' in raw) return { levels: {} };
        const read = this.input.tagLimits[p.path.toLowerCase()];
        if (!this.info(p) || !read) return undefined;
        const levels: LimitSource['levels'] = {};
        for (const [k, v] of Object.entries(read.levels ?? {})) {
            if (v && typeof v.value === 'number') levels[k as LimitLevel] = { value: v.value, from: `alarm ${v.alarm}` };
        }
        return { levels, ...(read.eng ? { eng: read.eng } : {}), ...(read.truncated ? { truncated: true } : {}) };
    }

    /** A numeric pen's limits as set, whether or not they apply to how it is drawn; null when off. */
    limitsSet(p: PenState): ResolvedLimits | null {
        if (this.discrete(p)) return null;
        return resolveLimits(p.limits, this.limitSource(p), p.kind === 'bound');
    }

    /** Whether a pen's limits apply to it as drawn: not to bars of a count or a sum per period (other units). */
    limitsApply(p: PenState): boolean {
        return limitsApply(this.style(p), this.barsKey(p) ? p.bars : undefined);
    }

    /**
     * Whether a pen shows limits that come from its tag, so they are read (and read again while it is
     * on screen): a visible numeric tag pen whose limits apply to it as drawn, with a level that takes
     * the tag's value.
     */
    followsTagLimits(p: PenState): boolean {
        return p.kind === 'tag' && !!p.path && p.visible && inheritsLevels(p.limits) && !this.discrete(p) && this.limitsApply(p);
    }

    /** The pen a calculation refers to: by id first, else by name (the one rule everywhere). */
    resolve(pens: PenState[], ref: string): PenState | undefined {
        // {#p1} is a stored id reference: that pen or none (never a pen that happens to be
        // named like it).
        if (ref.startsWith('#')) return pens.find((p) => p.id === ref.slice(1));
        const byId = pens.find((p) => p.id === ref);
        if (byId) return byId;
        // A name two pens share refers to neither: the calculation says so instead of
        // quietly using one of them.
        const named = pens.filter((p) => this.name(p).toLowerCase() === ref.toLowerCase());
        return named.length === 1 ? named[0] : undefined;
    }
}
