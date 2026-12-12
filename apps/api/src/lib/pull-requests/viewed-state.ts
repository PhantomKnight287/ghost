export type FileViewedState = 'VIEWED' | 'DISMISSED' | 'UNVIEWED';

export function viewedState(
  mark: string | undefined,
  current: string,
): FileViewedState {
  if (mark === undefined) return 'UNVIEWED';
  return mark === current ? 'VIEWED' : 'DISMISSED';
}
