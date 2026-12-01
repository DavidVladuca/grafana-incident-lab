import { LoaderCircle } from 'lucide-react';
import { timeSkipText } from '../data/timeSkip';

/** Covers the lab while a new run is written: skipping ahead, or moving to the next incident. */
export function TimeSkip({ kind }: { kind: keyof typeof timeSkipText }) {
  const { title, text } = timeSkipText[kind];
  return (
    <div className="timeskip" role="status">
      <div className="timeskip__box">
        <LoaderCircle className="timeskip__spinner" size={30} strokeWidth={1.8} aria-hidden="true" />
        <h2 className="timeskip__title">{title}</h2>
        <p className="timeskip__text">{text}</p>
      </div>
    </div>
  );
}
