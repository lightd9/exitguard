import { useId } from 'react';

export function ExitMark() {
  const id = useId().replace(/:/g, '');
  const mark = 'M10 5H4v14h6M4 12h13m-3-3 3 3-3 3M15 5h5v14h-5';
  return <svg className="exit-mark-3d" width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={`${id}-gold`} x1="4" y1="2" x2="28" y2="29" gradientUnits="userSpaceOnUse"><stop stopColor="#fff7a6" /><stop offset=".25" stopColor="#ffeb58" /><stop offset=".68" stopColor="#ebc72d" /><stop offset="1" stopColor="#c38b12" /></linearGradient>
      <linearGradient id={`${id}-edge`} x1="3" y1="6" x2="29" y2="30" gradientUnits="userSpaceOnUse"><stop stopColor="#d5b52a" /><stop offset=".58" stopColor="#9b6c12" /><stop offset="1" stopColor="#6f4710" /></linearGradient>
      <linearGradient id={`${id}-ink`} x1="8" y1="8" x2="24" y2="25" gradientUnits="userSpaceOnUse"><stop stopColor="#594713" /><stop offset=".45" stopColor="#2b260e" /><stop offset="1" stopColor="#16150c" /></linearGradient>
    </defs>
    <ellipse cx="17" cy="30" rx="11" ry="1.3" fill="#5a3a0b" opacity=".22" />
    <rect x="3.1" y="4" width="26.8" height="26.5" rx="7.3" fill={`url(#${id}-edge)`} />
    <rect x="2" y="1.5" width="27" height="27" rx="7.2" fill={`url(#${id}-gold)`} stroke="#ffe777" strokeWidth=".65" />
    <path d="M4.2 11V8.8a5 5 0 0 1 5-5h10.5" stroke="#fffbd1" strokeOpacity=".82" strokeWidth=".9" strokeLinecap="round" />
    <path d="M8.8 26.6h12.6a5.4 5.4 0 0 0 5.4-5.4v-4" stroke="#bd8b14" strokeOpacity=".8" strokeWidth=".8" strokeLinecap="round" />
    <g transform="translate(3.5 3.1)" strokeWidth="1.95" strokeLinecap="square" strokeLinejoin="miter">
      <path d={mark} transform="translate(0 .75)" stroke="#fff2a2" strokeOpacity=".75" />
      <path d={mark} stroke={`url(#${id}-ink)`} />
      <path d="M4 6v12M15.5 5H20" stroke="#514317" strokeWidth=".55" />
    </g>
  </svg>;
}

export default function Brand({ small = false }: { small?: boolean }) {
  return <span className={`brand ${small ? 'brand-small' : ''}`}><span className="brand-mark"><ExitMark /></span>{!small && <span>exit<span className="brand-second">guard</span><sup>β</sup></span>}</span>;
}
