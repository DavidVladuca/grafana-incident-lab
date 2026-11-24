import { useEffect, useState } from 'react';
import { ArrowUpRight, Clock3, SquareArrowUpRight, Star, UserRound } from 'lucide-react';
import type { Brief } from '../data/briefs';
import type { Review } from '../game/reviews';
import { LabLogo } from './LabLogo';

function Stars({ rating }: { rating: number }) {
  return (
    <span className="stars" aria-label={`${rating} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => {
        const filled = i < rating;
        return (
          <Star
            key={i}
            size={15}
            strokeWidth={1}
            color={filled ? 'var(--star)' : 'var(--star-empty)'}
            fill={filled ? 'var(--star)' : 'var(--star-empty)'}
          />
        );
      })}
    </span>
  );
}

/** "just now", "3 min ago" */
export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1 ? 'just now' : `${minutes} min ago`;
}

function ReviewItem({ review, now }: { review: Review; now: number }) {
  return (
    <li className="review">
      <span className="review__avatar" style={{ background: review.color }}>
        {review.initials}
      </span>
      <div>
        <div className="review__top">
          <Stars rating={review.rating} />
          <span className="review__time">{ago(now - review.createdAt)}</span>
        </div>
        <p className="review__text">{review.text}</p>
      </div>
    </li>
  );
}

interface IncidentPanelProps {
  brief: Brief;
  reviews: Review[];
  /** When this browser first saw the incident (ms since epoch). */
  since: number | null;
  onOpenGrafana: () => void;
}

export function IncidentPanel({ brief, reviews, since, onOpenGrafana }: IncidentPanelProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <aside className="incident">
      <h1 className="incident__title">
        Incident {brief.number} — {brief.title}
      </h1>
      <p className="incident__summary">{brief.summary}</p>

      <div className="incident__divider incident__divider--top" />

      <dl className="meta">
        <dt>
          <SquareArrowUpRight className="meta__icon" size={17} strokeWidth={1.6} />
          <span className="meta__label">Impact</span>
        </dt>
        <dd>{brief.impact}</dd>
        <dt>
          <Clock3 className="meta__icon" size={17} strokeWidth={1.6} />
          <span className="meta__label">Reported</span>
        </dt>
        <dd>{since === null ? '—' : ago(now - since)}</dd>
        <dt>
          <UserRound className="meta__icon" size={17} strokeWidth={1.6} />
          <span className="meta__label">Affects</span>
        </dt>
        <dd>{brief.affects}</dd>
      </dl>

      <button className="grafana-btn" onClick={onOpenGrafana}>
        <LabLogo size={18} className="grafana-btn__logo" />
        <span className="grafana-btn__label">Open Grafana</span>
        <ArrowUpRight size={20} strokeWidth={2} />
      </button>

      <div className="incident__divider incident__divider--mid" />

      <section className="reviews">
        <h2 className="reviews__title">User reviews</h2>
        {reviews.length === 0 ? (
          <p className="reviews__empty">No new reviews yet. They appear as customers use the shop.</p>
        ) : (
          <ul className="reviews__list">
            {reviews.map((review) => (
              <ReviewItem key={review.id} review={review} now={now} />
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}
