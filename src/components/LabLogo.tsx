// Placeholder brand mark (orange cog + swirl), sized like the design's logo.
// Swap for the official logo asset if you have permission to use it.
let uid = 0;

export function LabLogo({ size = 30 }: { size?: number }) {
  const id = `lab-logo-${uid++}`;
  const teeth = Array.from({ length: 9 }, (_, i) => (i * 360) / 9);
  return (
    <svg width={size} height={size * (32 / 30)} viewBox="0 0 30 32" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="1" x2="0.6" y2="0">
          <stop offset="0%" stopColor="#f15a24" />
          <stop offset="100%" stopColor="#fbb33a" />
        </linearGradient>
      </defs>
      <g fill={`url(#${id})`}>
        {teeth.map((deg) => (
          <rect key={deg} x="13" y="2" width="4" height="6" rx="1.4" transform={`rotate(${deg} 15 16)`} />
        ))}
        <path
          fillRule="evenodd"
          d="M15 5.5a10.5 10.5 0 1 1 0 21a10.5 10.5 0 0 1 0-21Zm0 4a6.5 6.5 0 1 0 6.5 6.5h-3a3.5 3.5 0 1 1-3.5-3.5Z"
        />
      </g>
    </svg>
  );
}
