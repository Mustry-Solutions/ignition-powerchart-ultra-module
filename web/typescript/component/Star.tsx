import * as React from 'react';
/** A chart's star: an outline, or filled when the user starred it. */
export function starIcon(on: boolean): React.ReactElement {
    return (
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="pcu-star__icon">
            <path d="M8 1.6l1.95 4.03 4.43.6-3.23 3.08.8 4.4L8 11.6l-3.95 2.11.8-4.4L1.62 6.23l4.43-.6z"
                fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        </svg>
    );
}
