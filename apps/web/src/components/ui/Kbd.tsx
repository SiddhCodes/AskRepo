export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-[var(--gray-200)] bg-[var(--bg-100)] font-mono text-[12px] font-medium text-[var(--gray-900)]">
      {children}
    </kbd>
  );
}
