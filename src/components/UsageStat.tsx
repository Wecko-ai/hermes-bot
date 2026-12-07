export function UsageStat({ label, value, title }: { label: string; value: string; title?: string }) {
  return <div className="usage-stat" title={title}><dt>{label}</dt><dd>{value}</dd></div>
}
