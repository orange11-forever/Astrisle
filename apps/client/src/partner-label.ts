/** Keep names familiar and extend the ID suffix only for ambiguous choices. */
export function partnerLabel(id: string, roster: readonly { id: string; name: string }[]): string {
  const partner = roster.find((p) => p.id === id);
  if (!partner) return id;
  const others = roster.filter((p) => p.name === partner.name && p.id !== id);
  if (!others.length) return partner.name;
  let length = 6;
  while (length < id.length && others.some((p) => p.id.slice(-length) === id.slice(-length)))
    length++;
  return `${partner.name} · ${id.slice(-length)}`;
}
