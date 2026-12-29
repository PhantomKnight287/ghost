type Box = { top: number; bottom: number; left: number };
type Size = { width: number; height: number };

/** Space between the list and the line, and between the list and the window's edge. */
const GAP = 4;
const MARGIN = 8;

/** Everything that decides where a textarea wraps its text. */
const TEXT_STYLES = [
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "direction",
  "fontFamily",
  "fontSize",
  "fontStretch",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "tabSize",
  "textAlign",
  "textIndent",
  "textTransform",
  "wordBreak",
  "wordSpacing",
] as const;

/** Where the character at `index` of a textarea is in the window. A textarea does not say, so a hidden copy of its text is laid out and measured. A line scrolled out of sight counts as at the edge it left by. */
export function characterBox(
  textarea: HTMLTextAreaElement,
  index: number,
): Box {
  const copy = document.createElement("div");
  const style = getComputedStyle(textarea);
  for (const property of TEXT_STYLES) copy.style[property] = style[property];
  const rect = textarea.getBoundingClientRect();
  Object.assign(copy.style, {
    position: "fixed",
    top: "0",
    left: "0",
    boxSizing: "border-box",
    borderStyle: "solid",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    // Without the scrollbar, which takes its width from the text.
    width: `${rect.width - (textarea.offsetWidth - textarea.clientWidth - textarea.clientLeft * 2)}px`,
  });
  const character = document.createElement("span");
  character.textContent = textarea.value[index] ?? "";
  // The rest is there too, since the word the character starts wraps as a whole.
  copy.append(
    textarea.value.slice(0, index),
    character,
    textarea.value.slice(index + 1),
  );
  document.body.append(copy);
  const origin = copy.getBoundingClientRect();
  const measured = character.getBoundingClientRect();
  copy.remove();

  const inSight = (y: number) => Math.min(Math.max(y, rect.top), rect.bottom);
  const down = rect.top - origin.top - textarea.scrollTop;
  return {
    top: inSight(measured.top + down),
    bottom: inSight(measured.bottom + down),
    left: rect.left + measured.left - origin.left,
  };
}

/** Just below `at`, or above it when only that side has room, and always inside the window. */
export function placeList(at: Box, list: Size, view: Size) {
  const below = at.bottom + GAP;
  const above = at.top - GAP - list.height;
  const lowest = view.height - MARGIN - list.height;
  return {
    top: Math.max(
      MARGIN,
      below > lowest && above >= MARGIN ? above : Math.min(below, lowest),
    ),
    left: Math.max(MARGIN, Math.min(at.left, view.width - MARGIN - list.width)),
  };
}
