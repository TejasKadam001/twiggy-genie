/** Every dish drawn from above, in code. The name decides the drawing, so any dish in the menu gets a picture. */
import { memo, type ReactNode } from 'react';

const GREEN = '#4f9a35';
/** Repeatable scatter, so a dish looks the same each time it is drawn. */
const spot = (i: number, reach: number): [number, number] => {
  const angle = i * 2.39996;
  const r = Math.sqrt((i + 0.5) / 26) * reach;
  return [50 + Math.cos(angle) * r, 50 + Math.sin(angle) * r];
};
const many = (n: number, draw: (i: number) => ReactNode) => Array.from({ length: n }, (_, i) => draw(i));
const herbs = (n = 7, reach = 30) => many(n, (i) => {
  const [x, y] = spot(i * 3 + 2, reach);
  return <path key={`h${i}`} d="M0 0c2-4 6-4 7-1-2 3-5 3-7 1Z" fill={GREEN} transform={`translate(${x} ${y}) rotate(${i * 67})`} />;
});

const curry = (sauce: string, piece: string | null, square = false) => (
  <>
    <circle cx="50" cy="50" r="39" fill={sauce} />
    <path d="M22 44a30 30 0 0 1 40-20" stroke="#fff" strokeOpacity=".28" strokeWidth="5" strokeLinecap="round" fill="none" />
    {piece && many(7, (i) => {
      const [x, y] = spot(i * 3 + 1, 30);
      return square
        ? <rect key={i} x={x - 6} y={y - 6} width="12" height="12" rx="2.5" fill={piece} transform={`rotate(${i * 31} ${x} ${y})`} />
        : <ellipse key={i} cx={x} cy={y} rx="8" ry="6" fill={piece} transform={`rotate(${i * 47} ${x} ${y})`} />;
    })}
    <path d="M38 62c10 8 26 2 25-9s-15-13-19-5 6 12 11 7" stroke="#fff3dc" strokeWidth="2.6" fill="none" strokeLinecap="round" opacity=".9" />
    {herbs()}
  </>
);
const rice = (base: string, grain: string, extra: string | null) => (
  <>
    <circle cx="50" cy="50" r="39" fill={base} />
    {many(54, (i) => {
      const [x, y] = spot(i / 2, 36);
      return <path key={i} d="M-4 0h8" stroke={i % 4 === 0 ? '#fffaf0' : grain} strokeWidth="2.6" strokeLinecap="round" transform={`translate(${x} ${y}) rotate(${i * 73})`} />;
    })}
    {extra && many(5, (i) => { const [x, y] = spot(i * 4 + 2, 28); return <ellipse key={`e${i}`} cx={x} cy={y} rx="7" ry="5.5" fill={extra} transform={`rotate(${i * 50} ${x} ${y})`} />; })}
    {herbs(6)}
  </>
);
const balls = (syrup: string, ball: string, shine: string, n: number) => (
  <>
    <circle cx="50" cy="50" r="39" fill={syrup} />
    {many(n, (i) => {
      const a = (i / n) * Math.PI * 2 - 0.6;
      const [x, y] = [50 + Math.cos(a) * 18, 50 + Math.sin(a) * 18];
      return <g key={i}><circle cx={x} cy={y + 1.5} r="12.5" fill="#000" opacity=".14" /><circle cx={x} cy={y} r="12" fill={ball} /><circle cx={x - 4} cy={y - 4.5} r="3" fill={shine} opacity=".75" /></g>;
    })}
    {herbs(4, 16)}
  </>
);
const chutneys = (
  <>
    <circle cx="28" cy="28" r="11" fill="#e8ecec" /><circle cx="28" cy="28" r="8.5" fill="#f3f5e4" />
    <circle cx="50" cy="19" r="9" fill="#e8ecec" /><circle cx="50" cy="19" r="6.8" fill="#c9401f" />
  </>
);
const dosa = (fold: string) => (
  <>
    {chutneys}
    <g transform="rotate(-28 50 56)">
      <rect x="8" y="46" width="84" height="25" rx="12" fill="#000" opacity=".15" /><rect x="8" y="43" width="84" height="25" rx="12" fill="#e2952f" />
      <rect x="8" y="43" width="84" height="11" rx="5.5" fill="#f4b954" />
      <path d="M20 60h12M40 63h9M60 59h16" stroke="#a95a15" strokeWidth="2.4" strokeLinecap="round" /><path d="M9 57a12 12 0 0 1 9-13" stroke={fold} strokeWidth="5" fill="none" strokeLinecap="round" />
    </g>
  </>
);
const rounds = (fill: string, shade: string, hole: boolean) => (
  <>
    {chutneys}
    {[[38, 56], [64, 50], [57, 73]].map(([x, y]) => (
      <g key={x}><circle cx={x} cy={y! + 2} r="14.5" fill="#000" opacity=".13" /><circle cx={x} cy={y} r="14" fill={fill} /><circle cx={x} cy={y} r="10" fill="none" stroke={shade} strokeWidth="2" opacity=".5" />
        {hole && <circle cx={x} cy={y} r="4.5" fill="#6d3a10" />}</g>
    ))}
  </>
);
const puri = (
  <>
    <circle cx="50" cy="50" r="13" fill="#e8ecec" /><circle cx="50" cy="50" r="10.5" fill="#5d8a2b" />
    {many(6, (i) => { const a = (i / 6) * Math.PI * 2; const [x, y] = [50 + Math.cos(a) * 26, 50 + Math.sin(a) * 26];
      return <g key={i}><circle cx={x} cy={y + 1.5} r="11" fill="#000" opacity=".13" /><circle cx={x} cy={y} r="10.5" fill="#e9ab4a" /><circle cx={x} cy={y} r="5.5" fill="#7a3d12" /><circle cx={x + 1} cy={y} r="2.6" fill="#f0d27a" /></g>; })}
  </>
);
const noodles = (
  <>
    <circle cx="50" cy="50" r="39" fill="#d98b2c" />
    {many(9, (i) => <path key={i} d={`M${18 + i * 2} ${26 + i * 6}c14-14 22 12 36 0s14 10 ${26 - i * 2} 2`} stroke={i % 2 ? '#f7cf7a' : '#efb654'} strokeWidth="3.6" fill="none" strokeLinecap="round" />)}
    {many(6, (i) => { const [x, y] = spot(i * 3 + 2, 28); return <path key={`v${i}`} d="M-5 0h10" stroke={i % 2 ? '#d8432a' : GREEN} strokeWidth="3.4" strokeLinecap="round" transform={`translate(${x} ${y}) rotate(${i * 58})`} />; })}
  </>
);
const flatbread = (
  <>
    <circle cx="28" cy="28" r="11" fill="#e8ecec" /><circle cx="28" cy="28" r="8.5" fill="#8f3b16" />
    <circle cx="55" cy="58" r="27" fill="#000" opacity=".13" /><circle cx="55" cy="56" r="27" fill="#eab765" />
    {many(11, (i) => { const [x, y] = spot(i * 2, 22); return <ellipse key={i} cx={x + 5} cy={y + 6} rx="3.4" ry="2.3" fill="#a5601c" opacity=".7" transform={`rotate(${i * 40} ${x + 5} ${y + 6})`} />; })}
    <rect x="50" y="50" width="11" height="9" rx="2" fill="#ffe89a" />
  </>
);
const bun = (
  <>
    <circle cx="28" cy="28" r="11" fill="#e8ecec" /><circle cx="28" cy="28" r="8.5" fill="#cf4a1d" />
    {[[42, 60], [68, 50]].map(([x, y]) => <g key={x}><rect x={x! - 15} y={y! - 11} width="30" height="28" rx="11" fill="#000" opacity=".13" /><rect x={x! - 15} y={y! - 14} width="30" height="28" rx="11" fill="#d98a37" /><ellipse cx={x! - 3} cy={y! - 5} rx="8" ry="4" fill="#f4bf74" /></g>)}
    {herbs(4, 12)}
  </>
);
const salad = (
  <>
    <circle cx="50" cy="50" r="39" fill="#cfe3a4" />
    {many(12, (i) => { const [x, y] = spot(i * 2, 34); return <path key={i} d="M0-9c9 2 9 15 0 18-9-3-9-16 0-18Z" fill={i % 3 ? '#69ad3f' : '#93c653'} transform={`translate(${x} ${y}) rotate(${i * 51})`} />; })}
    {many(6, (i) => { const [x, y] = spot(i * 4 + 1, 28); return <circle key={`t${i}`} cx={x} cy={y} r="5" fill={i % 2 ? '#e2492c' : '#f7e9c8'} />; })}
  </>
);
const squares = (fill: string, top: string) => (
  <>{[[36, 38], [62, 42], [48, 64]].map(([x, y], i) => <g key={i} transform={`rotate(${i * 17 - 12} ${x} ${y})`}><rect x={x! - 12} y={y! - 10} width="24" height="24" rx="4" fill="#000" opacity=".15" /><rect x={x! - 12} y={y! - 12} width="24" height="24" rx="4" fill={fill} /><path d={`M${x! - 7} ${y! - 5}h5M${x! + 2} ${y! + 1}h5M${x! - 5} ${y! + 6}h4`} stroke={top} strokeWidth="3" strokeLinecap="round" /></g>)}</>
);

const ART: [RegExp, ReactNode][] = [
  [/mysore/i, dosa('#c9401f')], [/dosa/i, dosa('#f9e3b0')], [/idli/i, rounds('#fbfaf3', '#d9d6c6', false)], [/medu/i, rounds('#c47a2b', '#7d4413', true)],
  [/rasmalai|custard/i, balls('#fbe9b4', '#fdd970', '#fff', 3)], [/jamun/i, balls('#c9761f', '#6e2c10', '#ffc98a', 4)], [/pani puri|bhel|chaat/i, puri],
  [/noodle/i, noodles], [/brownie/i, squares('#4a2412', '#8a5232')], [/chikki/i, squares('#c98a3a', '#f3d59a')], [/salad|bowl/i, salad],
  [/schezwan/i, rice('#c9451f', '#ec7d3a', '#f3c14d')], [/biryani/i, rice('#dd9427', '#f6cf73', '#8a431b')], [/lemon|khichdi|upma|thali/i, rice('#e9bd3a', '#fbe38c', null)], [/rice/i, rice('#ece4cf', '#fff', '#f1c453')],
  [/paratha|bhature|roll/i, flatbread], [/pav|dabeli/i, bun],
  [/palak/i, curry('#4c7f2c', '#fbf4e0', true)], [/dal/i, curry('#7c3a1c', null)], [/kadai|chilli paneer/i, curry('#b8361a', '#fbf1d9', true)], [/paneer/i, curry('#ea7b2c', '#fdf3dc', true)],
  [/manchurian|kung/i, curry('#8c2b16', '#c25a25')], [/fish|prawn|crab/i, curry('#dd6a28', '#f8b08a')], [/rogan|mutton|chettinad/i, curry('#9a2817', '#5e2412')], [/chicken/i, curry('#e06a24', '#b8562a')],
];

export const DishArt = memo(function DishArt({ name }: { name: string }) {
  const food = ART.find(([test]) => test.test(name))?.[1] ?? curry('#d8762a', '#f7dfae');
  return (
    <svg className="dish-art" viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="48.5" fill="#aab4b2" /><circle cx="50" cy="50" r="46.5" fill="#eef2f1" /><circle cx="50" cy="50" r="41" fill="#d3dbd9" /><circle cx="50" cy="50" r="40" fill="#dfe6e4" />
      {food}
      <path d="M9.5 40A42 42 0 0 1 40 9.5" stroke="#fff" strokeWidth="3" strokeLinecap="round" fill="none" />
    </svg>
  );
});

/** A cut banana leaf: flat on the left, pointed on the right, torn along the veins as real ones are. */
export const Leaf = memo(function Leaf() {
  const veins = many(46, (i) => { const x = 20 + i * 29; const end = Math.max(0, 1 - ((x - 900) / 560) ** 2 * (x > 900 ? 1 : 0)); return <path key={i} d={`M${x} 280Q${x + 26} ${280 - 130 * end} ${x + 74} ${280 - 272 * end}M${x} 280Q${x + 26} ${280 + 130 * end} ${x + 74} ${280 + 272 * end}`} />; });
  return (
    <svg className="leaf-shape" viewBox="0 0 1440 560" preserveAspectRatio="none" aria-hidden="true">
      <path className="leaf-fill" d="M0 34C150 6 330 10 452 12l-16 62 34-61C640 2 800 4 880 14l-20 88 42-85c220 18 420 108 538 263-118 155-300 240-520 262l-30-70 6 73c-160 14-330 12-470 6l-22-54-6 53C200 548 90 540 0 526Z" />
      <clipPath id="leaf-cut"><path d="M0 34C150 6 330 10 452 12l-16 62 34-61C640 2 800 4 880 14l-20 88 42-85c220 18 420 108 538 263-118 155-300 240-520 262l-30-70 6 73c-160 14-330 12-470 6l-22-54-6 53C200 548 90 540 0 526Z" /></clipPath>
      <g clipPath="url(#leaf-cut)"><path d="M0 280H1440V560H0Z" fill="#000" opacity=".07" /><g className="leaf-veins">{veins}</g></g>
      <path className="leaf-rib" d="M0 272 1440 280 0 288Z" />
    </svg>
  );
});

export function Scooter() {
  return (
    <svg className="scooter" viewBox="0 0 90 70" aria-hidden="true">
      <rect x="6" y="14" width="25" height="24" rx="4" fill="#ffb31a" /><path d="M12 26c3-6 10-6 12-1-3 5-9 5-12 1Z" fill="#14522f" />
      <path d="M10 46c0-6 6-8 14-8h22l8 10h8l6-26" stroke="#d63a1f" strokeWidth="8" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d="M62 18h11" stroke="var(--tyre)" strokeWidth="5" strokeLinecap="round" />
      <path d="M42 36l-2-18 14 6 10-1" stroke="#1d4b7c" strokeWidth="8" fill="none" strokeLinecap="round" strokeLinejoin="round" /><circle cx="41" cy="8" r="7.5" fill="var(--tyre)" /><path d="M43 9h7" stroke="#f1c39a" strokeWidth="4" strokeLinecap="round" />
      {[20, 70].map((x) => <g key={x} className="wheel" style={{ transformOrigin: `${x}px 56px` }}><circle cx={x} cy="56" r="10" fill="var(--tyre)" /><circle cx={x} cy="56" r="4" fill="#7d9486" /><path d={`M${x} 48v16`} stroke="#7d9486" strokeWidth="1.6" /></g>)}
    </svg>
  );
}
