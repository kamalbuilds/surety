import type { Phase } from './api';

const WAX = '#9b2c1c';
const WAX_DARK = '#6e1d12';
// scalloped wax edge
function blob(cx: number, cy: number, r: number) {
  const n = 18; let d = '';
  for (let i = 0; i <= n * 2; i++) {
    const a = (i / (n * 2)) * Math.PI * 2;
    const rr = r + (i % 2 ? -4 : 3) + Math.sin(i * 1.7) * 2;
    d += (i ? 'L' : 'M') + (cx + Math.cos(a) * rr).toFixed(1) + ' ' + (cy + Math.sin(a) * rr).toFixed(1);
  }
  return d + 'Z';
}
const EDGE = blob(100, 100, 70);

const SPLIT: Record<Phase, { dx: number; rot: number; crack: boolean }> = {
  open: { dx: 0, rot: 0, crack: false },
  delivered: { dx: 0, rot: 0, crack: false },
  contested: { dx: 3, rot: 3, crack: true },
  released: { dx: 34, rot: 9, crack: true },
  refunded: { dx: 34, rot: 9, crack: true },
  unknown: { dx: 0, rot: 0, crack: false },
};

export function Seal({ phase, size = 220 }: { phase: Phase; size?: number }) {
  const s = SPLIT[phase];
  const half = (side: -1 | 1) => (
    <g
      className="seal-half"
      style={{ transform: `translate(${side * s.dx}px, 0) rotate(${side * s.rot}deg)`, transformOrigin: '100px 100px' }}
      clipPath={`url(#half${side})`}
    >
      <path d={EDGE} fill={WAX} />
      <circle cx="100" cy="100" r="54" fill="none" stroke={WAX_DARK} strokeWidth="2" />
      <circle cx="100" cy="100" r="46" fill="none" stroke={WAX_DARK} strokeWidth="1" opacity=".6" />
      <path id={`arc${side}`} d="M100 100 m-38 0 a38 38 0 1 1 76 0 a38 38 0 1 1 -76 0" fill="none" />
      <text fontFamily="IBM Plex Mono" fontSize="8.5" letterSpacing="3.2" fill={WAX_DARK}>
        <textPath href={`#arc${side}`}>SURETY · ESCROW · SURETY · ESCROW ·</textPath>
      </text>
      <text x="100" y="116" textAnchor="middle" fontFamily="Fraunces Variable, serif" fontWeight="700" fontSize="46" fill={WAX_DARK}>S</text>
    </g>
  );
  return (
    <svg className={`seal seal-${phase}`} viewBox="0 0 200 200" width={size} height={size} role="img" aria-label={`escrow seal: ${phase}`}>
      <defs>
        <clipPath id="half-1"><path d="M0 0H100L96 40L104 80L97 120L103 160L100 200H0Z" /></clipPath>
        <clipPath id="half1"><path d="M100 0H200V200H100L103 160L97 120L104 80L96 40Z" /></clipPath>
      </defs>
      <path d="M100 -10 V210" stroke="#17150f" strokeWidth="3" opacity=".25" />
      {half(-1)}
      {half(1)}
      {phase === 'delivered' && <path d="M72 100l20 20 38-44" fill="none" stroke="#efe4cf" strokeWidth="5" strokeLinecap="round" opacity=".9" />}
    </svg>
  );
}
