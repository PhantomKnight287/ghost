// One digit stands for a whole list number: matching the rest too would rescan a long run of digits from each of them.
const TASK_BOX = /((?:[-+*]|\d[.)])\s+\[)[ xX](?=\])/g;

/** Whether `after` is `before` with nothing changed but which task list boxes are ticked. */
export function onlyTogglesTasks(before: string | null, after: string | null) {
  const unticked = (body: string | null) =>
    (body ?? '').replace(TASK_BOX, '$1 ');
  return unticked(before) === unticked(after);
}
