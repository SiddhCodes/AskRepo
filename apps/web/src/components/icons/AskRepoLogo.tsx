interface AskRepoLogoProps {
  className?: string;
}

export function AskRepoLogo({ className = 'h-6 w-6' }: AskRepoLogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect width="24" height="24" rx="6" fill="var(--gray-1000)" />
      <path
        d="M7.5 6.75V9.25C7.5 11.18 9.07 12.75 11 12.75H12M16.5 6.75V9.25C16.5 11.18 14.93 12.75 13 12.75H12M12 12.75V17.5"
        stroke="var(--bg-100)"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="7.5" cy="6.75" r="1.65" fill="var(--bg-100)" />
      <circle cx="16.5" cy="6.75" r="1.65" fill="var(--blue-500)" />
      <circle cx="12" cy="17.5" r="1.65" fill="var(--blue-500)" />
    </svg>
  );
}
