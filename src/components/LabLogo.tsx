// Grafana logo (public/grafana-logo.png, 500×520), used on the Open Grafana button.
// The app logo in the header is public/lab-logo.png.
export function LabLogo({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <img
      className={className}
      src="/grafana-logo.png"
      width={size}
      height={Math.round(size * (520 / 500))}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
