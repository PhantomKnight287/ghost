/** The section a reader is in: the last whose top has scrolled above `line`, or the last of all once the page can scroll no further, since the final sections may be too short to reach the line. Null above the first. */
export function activeSection<Id extends string>(
  sections: { id: Id; top: number }[],
  line: number,
  atBottom: boolean,
): Id | null {
  if (atBottom && sections.length > 0) return sections.at(-1)!.id;
  return sections.findLast((section) => section.top <= line)?.id ?? null;
}
