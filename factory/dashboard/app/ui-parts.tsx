export function Fill({ className, percent }: { className?: string; percent: number }) {
  return <span className={className} ref={(node) => { if (node) node.style.width = `${percent}%`; }} />;
}
