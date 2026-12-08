import { useId } from 'react';

type DimensionalIconKind = 'wallet' | 'take-profit' | 'stop-loss' | 'receipt' | 'warning';

/** Small, solid objects with a shared upper-left light and visible beveled edges. */
export function DimensionalIcon({ kind, className = '' }: { kind: DimensionalIconKind; className?: string }) {
  const id = useId().replace(/:/g, '');
  const isStop = kind === 'stop-loss';
  const colors = isStop
    ? { light: '#ff8e82', face: '#ed3333', edge: '#ba151b', deep: '#7d101b' }
    : { light: '#77e5a0', face: '#16a34a', edge: '#087b36', deep: '#07552d' };

  if (kind === 'receipt') return <svg className={`dimensional-icon dimensional-receipt ${className}`} width="52" height="52" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={`${id}-paper`} x1="7" y1="3" x2="25" y2="29" gradientUnits="userSpaceOnUse"><stop stopColor="#f3fff9" /><stop offset=".45" stopColor="#d7f5e8" /><stop offset="1" stopColor="#88cbb0" /></linearGradient>
      <linearGradient id={`${id}-paper-edge`} x1="8" y1="5" x2="25" y2="29" gradientUnits="userSpaceOnUse"><stop stopColor="#89c9b1" /><stop offset="1" stopColor="#35775f" /></linearGradient>
      <linearGradient id={`${id}-fold`} x1="19" y1="3" x2="25" y2="10" gradientUnits="userSpaceOnUse"><stop stopColor="#f7fffc" /><stop offset="1" stopColor="#a0d9c2" /></linearGradient>
      <linearGradient id={`${id}-seal`} x1="17" y1="17" x2="28" y2="29" gradientUnits="userSpaceOnUse"><stop stopColor="#8ae1bd" /><stop offset=".4" stopColor="#45b68a" /><stop offset="1" stopColor="#1b795b" /></linearGradient>
    </defs>
    <ellipse cx="18" cy="30.3" rx="11.8" ry="1.3" fill="#0a3626" opacity=".2" />
    <path d="M9 4h10.7l6.6 6.4v16.2a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" fill={`url(#${id}-paper-edge)`} />
    <path d="M7.7 2.5H19l6 6v16.6a2 2 0 0 1-2 2H7.7a2 2 0 0 1-2-2V4.5a2 2 0 0 1 2-2Z" fill={`url(#${id}-paper)`} stroke="#b7e4ce" strokeWidth=".55" />
    <path d="M19 2.5v5.1a1 1 0 0 0 1 1h5" fill="#70ae94" />
    <path d="M19 2.5v4.8a1 1 0 0 0 1 1h4.7L19 2.5Z" fill={`url(#${id}-fold)`} />
    <path d="M7.2 9V5.2a1.2 1.2 0 0 1 1.2-1.2h8.2" stroke="#fff" strokeOpacity=".8" strokeWidth=".7" strokeLinecap="round" />
    <path d="M9.4 11.9h10.1M9.4 15.1h7.8M9.4 18.3h5.1" stroke="#699f89" strokeWidth="1.15" strokeLinecap="round" />
    <path d="M9.4 23.2h4.4" stroke="#88bba4" strokeWidth=".85" strokeLinecap="round" />
    <circle cx="22.4" cy="23.7" r="7.2" fill="#185b43" />
    <circle cx="21.9" cy="22.7" r="7.1" fill={`url(#${id}-seal)`} stroke="#8bdbb8" strokeWidth=".55" />
    <path d="M16.9 20.8a5.3 5.3 0 0 1 4.8-3.5" stroke="#c0f3da" strokeOpacity=".7" strokeWidth=".7" strokeLinecap="round" />
    <path d="m18.4 23.3 2.5 2.5 4.9-5.6" stroke="#126446" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    <path d="m18.1 22.7 2.5 2.5 4.9-5.6" stroke="#f0fff7" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;

  if (kind === 'warning') return <svg className={`dimensional-icon dimensional-warning ${className}`} width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={`${id}-warning-face`} x1="8" y1="5" x2="24" y2="27" gradientUnits="userSpaceOnUse"><stop stopColor="#fff0af" /><stop offset=".4" stopColor="#efbd5f" /><stop offset="1" stopColor="#ba751f" /></linearGradient>
      <linearGradient id={`${id}-warning-edge`} x1="9" y1="11" x2="27" y2="29" gradientUnits="userSpaceOnUse"><stop stopColor="#bb7d2b" /><stop offset="1" stopColor="#623914" /></linearGradient>
    </defs>
    <ellipse cx="17" cy="29.4" rx="12" ry="1.4" fill="#5a340e" opacity=".25" />
    <path d="M14.3 4.9a1.9 1.9 0 0 1 3.3 0l11 19a2 2 0 0 1-1.7 3H5a2 2 0 0 1-1.7-3l11-19Z" transform="translate(1.3 1.7)" fill={`url(#${id}-warning-edge)`} />
    <path d="m28.6 23.9 1.3 1.7c.8 1.4-.2 3-1.7 3H6.3L5 26.9h21.9c1.5 0 2.5-1.6 1.7-3Z" fill="#704015" />
    <path d="M14.3 4.9a1.9 1.9 0 0 1 3.3 0l11 19a2 2 0 0 1-1.7 3H5a2 2 0 0 1-1.7-3l11-19Z" fill={`url(#${id}-warning-face)`} stroke="#f5cf83" strokeWidth=".6" />
    <path d="M5.2 23.3 15 6.2a1 1 0 0 1 1.7 0M6.6 25.4h18.2" stroke="#fff3c3" strokeWidth=".75" strokeLinecap="round" strokeOpacity=".85" />
    <path d="M16.4 11.5v6.7" stroke="#ffe6a5" strokeWidth="2.5" strokeLinecap="round" />
    <path d="M15.8 11v6.7" stroke="#6e411a" strokeWidth="2.5" strokeLinecap="round" />
    <circle cx="16.4" cy="22" r="1.45" fill="#ffe6a5" /><circle cx="15.8" cy="21.5" r="1.45" fill="#6e411a" />
  </svg>;

  if (kind === 'wallet') return <svg className={`dimensional-icon dimensional-wallet ${className}`} width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={`${id}-body`} x1="5" y1="8" x2="25" y2="26" gradientUnits="userSpaceOnUse"><stop stopColor="#a3d9ff" /><stop offset=".4" stopColor="#559fe7" /><stop offset="1" stopColor="#235d9d" /></linearGradient>
      <linearGradient id={`${id}-edge`} x1="8" y1="10" x2="25" y2="28" gradientUnits="userSpaceOnUse"><stop stopColor="#377dbc" /><stop offset="1" stopColor="#15345e" /></linearGradient>
      <linearGradient id={`${id}-clasp`} x1="20" y1="15" x2="28" y2="21" gradientUnits="userSpaceOnUse"><stop stopColor="#dfF3ff" /><stop offset="1" stopColor="#83bce9" /></linearGradient>
    </defs>
    <ellipse cx="17" cy="28" rx="11" ry="1.6" fill="#061528" opacity=".3" />
    <path d="M6 9.5 22.3 6.8c1.4-.2 2.6.8 2.6 2.2v9L6 21V9.5Z" fill="#173c69" />
    <path d="m7.6 9.2 13.8-2.1.6 3.8-14.4 2V9.2Z" fill="#cfebff" />
    <path d="m7.5 10.6 14.1-2.1" stroke="#83bae5" strokeWidth=".9" />
    <path d="M5 12.4a3 3 0 0 1 3-3h15.4a3 3 0 0 1 3 3v11.8a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V12.4Z" fill={`url(#${id}-edge)`} />
    <rect x="4.4" y="9.5" width="21" height="15.6" rx="3.1" fill={`url(#${id}-body)`} stroke="#9bd6ff" strokeWidth=".7" />
    <path d="M7.7 11.3h14.5M6.1 13v8.5" stroke="#d8f0ff" strokeOpacity=".55" strokeWidth=".8" strokeLinecap="round" />
    <path d="M20 15.4h6.8v7H20a3 3 0 0 1-3-3v-1a3 3 0 0 1 3-3Z" fill="#1e4e80" />
    <path d="M20 14.1h6.4v7H20a3 3 0 0 1-3-3v-1a3 3 0 0 1 3-3Z" fill={`url(#${id}-clasp)`} stroke="#c6e8ff" strokeWidth=".65" />
    <circle cx="20.4" cy="17.6" r="1.2" fill="#255888" /><circle cx="20.1" cy="17.2" r=".4" fill="#133b66" />
    <path d="M8 23.3h12" stroke="#1d609e" strokeOpacity=".7" strokeWidth=".7" strokeLinecap="round" />
  </svg>;

  const arrow = 'M6 20 17 9h-6V5h13v13h-4v-6L9 23 6 20Z';
  return <svg className={`dimensional-icon dimensional-arrow ${className}`} width="22" height="22" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={`${id}-face`} x1="8" y1="5" x2="22" y2="23" gradientUnits="userSpaceOnUse"><stop stopColor={colors.light} /><stop offset=".38" stopColor={colors.face} /><stop offset="1" stopColor={colors.edge} /></linearGradient>
      <linearGradient id={`${id}-edge`} x1="9" y1="10" x2="27" y2="28" gradientUnits="userSpaceOnUse"><stop stopColor={colors.edge} /><stop offset="1" stopColor={colors.deep} /></linearGradient>
    </defs>
    <ellipse cx="16.5" cy="26.5" rx="9.5" ry="1.6" fill={colors.deep} opacity=".14" />
    <g transform={isStop ? 'translate(30 29) rotate(180)' : undefined}>
      <path d={arrow} transform="translate(1.3 2)" fill={`url(#${id}-edge)`} />
      <path d="m24 5 1.3 2v13L24 18V5Zm-4 7 1.3 2v6L20 18v-6ZM9 23l1.3 2L7.3 22 6 20l3 3Z" fill={colors.deep} />
      <path d={arrow} fill={`url(#${id}-face)`} />
      <path d="M11.5 5.8h11.7v11.5M7 20l10.9-10.9" stroke={colors.light} strokeWidth=".85" strokeLinecap="round" strokeLinejoin="round" />
      <path d="m9 22 11-11" stroke={colors.deep} strokeOpacity=".45" strokeWidth=".65" />
    </g>
  </svg>;
}

export default DimensionalIcon;
