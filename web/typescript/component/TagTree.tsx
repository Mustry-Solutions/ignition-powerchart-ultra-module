/**
 * The Tags tab's search and tag tree as the side panel shows them: providers, folders and tags with
 * chevrons, icons and a checkbox for "on the chart", the search results in place of the tree, and
 * what a search that found nothing says. What they hold (folders read and open, the query and its
 * results) is the panel's TagTreeLoader, so another tab and back finds them as they were.
 */
import * as React from 'react';
import { Translation } from './translation';
import type { TagNodeInfo } from '../chart/penFacts';
import type { TagNode, TagTreeLoader } from './TagTreeLoader';

/** A screen used by touch only (no pointer that hovers): it is tapped, not clicked, and nothing is dragged. */
const touchOnly = (): boolean => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(hover: none)').matches;

export interface TagTreeProps {
    tree: TagTreeLoader;
    readOnly: boolean;
    /** The tag paths on the chart, in lower case. */
    onPaths: Set<string>;
    onToggleTag(node: TagNode): void;
    /** A tag already on the chart was clicked: point out its pen. */
    onRevealTag?(path: string): void;
}

/** Arrow keys move through a tree, Right and Left open and close a folder, Enter or Space picks. */
export function treeKey(e: React.KeyboardEvent<HTMLElement>, pick: () => void, folder?: { open: boolean; toggle(): void }): void {
    const rows = Array.from((e.currentTarget.closest('.pcu-tree-wrap, .pcu-tree-results') ?? document)
        .querySelectorAll<HTMLElement>('[role=treeitem]'));
    const i = rows.indexOf(e.currentTarget as HTMLElement);
    const focus = (k: number) => { const r = rows[Math.max(0, Math.min(rows.length - 1, k))]; if (r) r.focus(); };
    if (e.key === 'ArrowDown') { e.preventDefault(); focus(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focus(i - 1); }
    else if (e.key === 'Home') { e.preventDefault(); focus(0); }
    else if (e.key === 'End') { e.preventDefault(); focus(rows.length - 1); }
    else if (e.key === 'ArrowRight' && folder && !folder.open) { e.preventDefault(); folder.toggle(); }
    else if (e.key === 'ArrowLeft' && folder && folder.open) { e.preventDefault(); folder.toggle(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
}

/** The search box, then the results or the tree, as the Tags tab starts. */
export class TagTree extends React.Component<TagTreeProps> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    private renderTag(node: TagNode, depth: number, showPath = false, tabStop = false) {
        const t = this.context;
        const p = this.props;
        const on = p.onPaths.has(node.path.toLowerCase());
        const info = node.info;
        // The tag's name leads, as the legend names its pen; its tooltip (a friendly name) is grey beside it.
        const friendly = info?.friendlyName && info.friendlyName !== node.name ? info.friendlyName : '';
        const title = `${node.name}${friendly ? ` (${friendly})` : ''}\n${node.path}${info?.description ? `\n${info.description}` : ''}${info?.historyProvider ? `\n${t('Historian: {0}', info.historyProvider)}` : ''}`
            + `${info && !info.history ? `\n${t('Not historised: live values only')}` : ''}\n${on ? t('On the chart: untick to remove') : t('Click to add to the chart, or drag it onto the chart')}`;
        return (
            <li key={node.path} role="none">
                <div role="treeitem" aria-level={depth + 1} aria-selected={on} tabIndex={tabStop ? 0 : -1}
                    className={`pcu-tree__row pcu-tree__tag${on ? ' pcu-tree__tag--on' : ''}`}
                    style={{ paddingLeft: 6 + depth * 16 }} title={title} data-testid="pcu-tag" data-path={node.path} aria-pressed={on}
                    aria-disabled={p.readOnly || undefined}
                    draggable={!p.readOnly}
                    onDragStart={(e) => { e.dataTransfer.setData('application/x-pcu-tag', node.path); e.dataTransfer.setData('text/plain', node.path); e.dataTransfer.effectAllowed = 'copy'; }}
                    onClick={() => { if (on) p.onRevealTag?.(node.path); else if (!p.readOnly) p.onToggleTag(node); }}
                    onKeyDown={(e) => treeKey(e, () => { if (!p.readOnly) p.onToggleTag(node); })}>
                    {guides(depth)}
                    <span className="pcu-tree__caret" aria-hidden="true" />
                    <input type="checkbox" className="pcu-tree__check pcu-tree__check--live" checked={on} tabIndex={-1} aria-hidden="true"
                        disabled={p.readOnly} data-testid="pcu-tag-check"
                        onClick={(e) => e.stopPropagation()} onChange={() => p.onToggleTag(node)} />
                    {tagIcon(info)}
                    <span className="pcu-tree__name">
                        {node.name}
                        {friendly && <span className="pcu-tree__friendly" data-testid="pcu-tag-friendly"> {friendly}</span>}
                        {showPath && <span className="pcu-tree__path">{node.path}</span>}
                    </span>
                    {info?.unit && <span className="pcu-tree__unit">{info.unit}</span>}
                    {info && !info.history && <span className="pcu-tree__flag" title={t('Not historised')}>{t('live')}</span>}
                    {on && <span className="pcu-sr">{t('on the chart')}</span>}
                </div>
            </li>
        );
    }

    private renderNodes(nodes: TagNode[], depth: number): React.ReactNode {
        const t = this.context;
        const { tree } = this.props;
        return (
            <ul className="pcu-tree" role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? t('Tags') : undefined}>
                {nodes.map((n) => {
                    if (!n.folder) return this.renderTag(n, depth);
                    const f = tree.state.folders[n.path];
                    const open = !!f?.open;
                    const provider = /^\[[^\]]+\]$/.test(n.path) || (depth === 0 && /^\[[^\]]+\]/.test(n.name));
                    const toggle = () => tree.toggle(n.path);
                    return (
                        <li key={n.path} role="none">
                            <div role="treeitem" aria-level={depth + 1} aria-expanded={open} tabIndex={depth === 0 ? 0 : -1}
                                className="pcu-tree__row pcu-tree__folder" style={{ paddingLeft: 6 + depth * 16 }}
                                data-testid="pcu-folder" data-path={n.path} title={n.path}
                                onClick={toggle} onKeyDown={(e) => treeKey(e, toggle, { open, toggle })}>
                                {guides(depth)}
                                <span className={`pcu-tree__caret${open ? ' pcu-tree__caret--open' : ''}`} aria-hidden="true">
                                    <svg viewBox="0 0 10 10" width="10" height="10"><path d="M3 1.5L7 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                                </span>
                                {provider ? TREE_ICONS.provider : open ? TREE_ICONS.folderOpen : TREE_ICONS.folder}
                                <span className="pcu-tree__name">{n.name}</span>
                                {f?.loading && <span className="pcu-spinner" aria-label={t('Loading')} />}
                            </div>
                            {open && f.error && <div className="pcu-error" style={{ paddingLeft: 40 + depth * 16 }}>{f.error}</div>}
                            {open && f.children && (f.children.length
                                ? this.renderNodes(f.children, depth + 1)
                                : <div className="pcu-muted pcu-small" style={{ paddingLeft: 40 + depth * 16 }}>{t('Empty folder')}</div>)}
                            {open && f.cut !== undefined && (
                                <div className="pcu-muted pcu-small" style={{ paddingLeft: 40 + depth * 16 }} data-testid="pcu-folder-cut">
                                    {t('First {0} shown: search to find the others.', f.cut.toLocaleString('en-US'))}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        );
    }

    render() {
        const t = this.context;
        const { tree } = this.props;
        const s = tree.state;
        return (
            <>
                <input type="search" className="pcu-input pcu-search" placeholder={t('Search tags by name or path')} value={s.query}
                    aria-label={t('Search tags')} data-testid="pcu-search" onChange={(e) => tree.query(e.target.value)} />
                {!s.results && !s.searching && <p className="pcu-muted pcu-small pcu-tree__help" data-testid="pcu-tree-help">{touchOnly()
                    // (A finger taps, and a tag is not dragged out of a sheet over the chart.)
                    ? t('Tap a tag to put it on the chart. Untick it to take it off.')
                    : t('Click a tag to put it on the chart, or drag it onto the chart. Untick it to take it off.')}</p>}
                {s.results ? (
                    <div>
                        {s.searching && <div className="pcu-muted">{t('Searching…')}</div>}
                        {s.results.items.length === 0 && !s.searching
                            && <SearchNone query={s.query} complete={s.results.complete} roots={(s.roots ?? []).map((r) => r.path)} />}
                        <ul className="pcu-tree pcu-tree-results" role="tree" aria-label={t('Matching tags')}>{s.results.items.map((n, i) => this.renderTag(n, 0, true, i === 0))}</ul>
                        {!s.results.complete && s.results.items.length > 0 && <div className="pcu-muted">{t('Showing the first matches. Type more to narrow down.')}</div>}
                    </div>
                ) : s.searching ? <div className="pcu-muted">{t('Searching…')}</div> : (
                    <div className="pcu-tree-wrap">
                        {s.rootsError && <div className="pcu-error">{s.rootsError}</div>}
                        {!s.roots && !s.rootsError && <div className="pcu-muted">{t('Loading tags…')}</div>}
                        {s.roots && this.renderNodes(s.roots, 0)}
                    </div>
                )}
                {s.searchError && <div className="pcu-error">{s.searchError}</div>}
            </>
        );
    }
}

/**
 * What a search that found nothing says: no tag matches, or, when it stopped before it saw every
 * tag (a folder cut at its limit, its time up, a folder that could not be browsed), none in the
 * part it saw. A path typed outside the tags this chart may show says so too.
 */
export function SearchNone(p: { query: string; complete: boolean; roots: string[] }): JSX.Element {
    const t = React.useContext(Translation);
    return (
        <div className="pcu-muted" data-testid="pcu-search-none">
            {p.complete ? t('No tags match "{0}".', p.query)
                : t('No tags match "{0}" in the tags searched, but the search stopped before it saw every tag. Open the folders to look further.', p.query)}
            {/^\[|\//.test(p.query) && p.roots.length > 0 && <> {t('This chart shows tags under {0} only.', p.roots.join(', '))}</>}
        </div>
    );
}

/** Thin vertical lines that show which folder a row is in, as in a file tree. */
function guides(depth: number) {
    return Array.from({ length: depth }, (_, i) => (
        <span key={i} className="pcu-tree__guide" style={{ left: 14 + i * 16 }} aria-hidden="true" />
    ));
}

const ICON_PROPS = { viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true } as const;

/** The tree's icons (the folder one also heads a folder of saved charts). */
export const TREE_ICONS = {
    provider: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--provider"><ellipse cx="8" cy="3.8" rx="5.5" ry="2.1" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M2.5 3.8v8.4c0 1.2 2.5 2.1 5.5 2.1s5.5-.9 5.5-2.1V3.8M2.5 8c0 1.2 2.5 2.1 5.5 2.1s5.5-.9 5.5-2.1" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>,
    folder: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--folder"><path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.5 1.6h5.7c.7 0 1.2.5 1.2 1.2v6.4c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z" fill="currentColor" opacity="0.85" /></svg>,
    folderOpen: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--folder"><path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.5 1.6h5c.7 0 1.2.5 1.2 1.2v.9H4.3L2.2 12.6l-.7-.4z" fill="currentColor" opacity="0.6" /><path d="M4.1 7h10.6l-2 6.4H2z" fill="currentColor" opacity="0.85" /></svg>,
    number: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M4 11l2.2-6M7.8 11L10 5M3.6 7.2h7.6M3.2 9h7.6" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" /></svg>,
    bool: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><rect x="1.5" y="4.5" width="13" height="7" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="11" cy="8" r="2" fill="currentColor" /></svg>,
    text: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M4.5 11l2-6 2 6M5.2 9h2.6M10 8.2h2.2M10 10.2h2.2" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" /></svg>,
    tag: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><path d="M2 3.2v4.3l6.3 6.3 5.5-5.5L7.5 2H3.2C2.5 2 2 2.5 2 3.2z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /><circle cx="5" cy="5" r="1.1" fill="currentColor" /></svg>
};

/** A tag's icon by its data type: number, boolean, text, or a plain tag when not known. */
function tagIcon(info: TagNodeInfo | undefined): React.ReactElement {
    const t = (info?.dataType ?? '').toLowerCase();
    if (t.startsWith('bool')) return TREE_ICONS.bool;
    if (t.includes('string') || t.includes('text') || t === 'document') return TREE_ICONS.text;
    if (/int|float|double|long|short|byte|number/.test(t)) return TREE_ICONS.number;
    return TREE_ICONS.tag;
}
