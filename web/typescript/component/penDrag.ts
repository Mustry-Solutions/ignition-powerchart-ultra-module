/**
 * What a pen dragged from the Pens tab or the limits editor carries: its id, and the chart it comes from, since a
 * pen's id is that chart's own (two charts on a page both have a `p1`).
 */
export const PEN_DRAG = 'application/x-pcu-pen';
const PEN_CHART = 'application/x-pcu-chart';

/** Sets a pen of chart `scope` on a drag. */
export function setPenDrag(e: { dataTransfer: DataTransfer }, scope: string, id: string): void {
    e.dataTransfer.setData(PEN_DRAG, id);
    e.dataTransfer.setData(PEN_CHART, scope);
}

/** The id of the pen a drop brings, when it comes from chart `scope`; else none. */
export function penDropped(e: { dataTransfer: DataTransfer }, scope: string): string | null {
    const id = e.dataTransfer.getData(PEN_DRAG);
    return id && e.dataTransfer.getData(PEN_CHART) === scope ? id : null;
}
