export function maskUsername(name: string): string {
  return `${name.slice(0, Math.min(3, name.length - 1))}****`;
}
