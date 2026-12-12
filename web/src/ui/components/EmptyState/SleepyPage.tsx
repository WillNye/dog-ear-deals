/** The sleepy dog-eared page character from the empty state. Decorative. */
export function SleepyPage({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 110 96" aria-hidden="true" focusable="false">
      <ellipse cx="44" cy="90" rx="30" ry="4" fill="var(--text)" opacity=".08" />
      <g transform="rotate(-5 44 50)">
        <path d="M18 12h38l20 20v46a6 6 0 0 1-6 6H18a6 6 0 0 1-6-6V18a6 6 0 0 1 6-6z" fill="var(--surface)" />
        <path d="M18 12h38l20 20v46a6 6 0 0 1-6 6H18a6 6 0 0 1-6-6V18a6 6 0 0 1 6-6z" fill="none" stroke="var(--edge)" />
        <path d="M56 12v14a6 6 0 0 0 6 6h14z" fill="var(--accent)" />
        <path d="M27 52q4.5 4.5 9 0M47 52q4.5 4.5 9 0" stroke="var(--text)" strokeWidth="2.8" fill="none" strokeLinecap="round" />
        <circle cx="25" cy="61" r="4" fill="#FFD3B8" />
        <circle cx="58" cy="61" r="4" fill="#FFD3B8" />
        <path d="M38 64q3.5 2.5 7 0" stroke="var(--text)" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      </g>
      <text x="80" y="54" fontFamily="var(--disp)" fontWeight="800" fontSize="13" fill="var(--text)" opacity=".55">
        z
      </text>
      <text x="88" y="42" fontFamily="var(--disp)" fontWeight="800" fontSize="17" fill="var(--text)" opacity=".75">
        z
      </text>
      <text x="97" y="27" fontFamily="var(--disp)" fontWeight="800" fontSize="22" fill="var(--accent-text)">
        z
      </text>
    </svg>
  );
}
