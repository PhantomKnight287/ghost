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

/** Where the character at `index` sits in a textarea's text, from the textarea's top left corner as if it were not scrolled. A textarea does not say, so a hidden copy of its text is laid out and measured. */
export function measureCharacter(
  textarea: HTMLTextAreaElement,
  index: number,
): Box {
  const copy = document.createElement("div");
  const style = getComputedStyle(textarea);
  for (const property of TEXT_STYLES) copy.style[property] = style[property];
  // Without the scrollbar, which takes its width from the text.
  const scrollbar =
    textarea.offsetWidth -
    textarea.clientWidth -
    parseFloat(style.borderLeftWidth) -
    parseFloat(style.borderRightWidth);
  Object.assign(copy.style, {
    position: "fixed",
    top: "0",
    left: "0",
    boxSizing: "border-box",
    borderStyle: "solid",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    width: `${textarea.getBoundingClientRect().width - scrollbar}px`,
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
  const { top, bottom, left } = character.getBoundingClientRect();
  copy.remove();
  return {
    top: top - origin.top,
    bottom: bottom - origin.top,
    left: left - origin.left,
  };
}

/** Where a character `measureCharacter` found is in the window now. A line scrolled out of sight counts as at the edge it left by. */
export function inWindow(textarea: HTMLTextAreaElement, character: Box): Box {
  const rect = textarea.getBoundingClientRect();
  const inSight = (y: number) =>
    Math.min(
      Math.max(rect.top + y - textarea.scrollTop, rect.top),
      rect.bottom,
    );
  return {
    top: inSight(character.top),
    bottom: inSight(character.bottom),
    left: rect.left + character.left,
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
