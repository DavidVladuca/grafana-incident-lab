import { useRef } from 'react';
import { LoaderCircle } from 'lucide-react';
import { timeSkipText } from '../data/timeSkip';

/** Covers the lab while a new run is written: skipping ahead, or moving to the next incident. */
export function TimeSkip({ kind, progress }: { kind: keyof typeof timeSkipText; progress: number | null }) {
  const { title, text } = timeSkipText[kind];
  // "Starting…" shows only until the generator first says how far the history has got. After that the bar only shows
  // percentages, and never goes back: a missing answer keeps the last one, and the bar does not step backwards.
  const furthest = useRef<number | null>(null);
  if (progress !== null) furthest.current = Math.max(furthest.current ?? 0, progress);
  const percent = furthest.current === null ? null : Math.round(100 * furthest.current);
  return (
    <div className="timeskip" role="status">
      <div className="timeskip__box">
        <LoaderCircle className="timeskip__spinner" size={30} strokeWidth={1.8} aria-hidden="true" />
        <h2 className="timeskip__title">{title}</h2>
        <p className="timeskip__text">{text}</p>
        <div
          className={`timeskip__bar${percent === null ? ' timeskip__bar--unknown' : ''}`}
          role="progressbar"
          aria-label="Writing the history"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
        >
          <div className="timeskip__fill" style={percent === null ? undefined : { width: `${percent}%` }} />
        </div>
        <p className="timeskip__percent">{percent === null ? 'Starting…' : `${percent}%`}</p>
      </div>
    </div>
  );
}
