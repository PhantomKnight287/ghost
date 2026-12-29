type Box = { top: number; bottom: number; left: number };
type Size = { width: number; height: number };
type Area = Size & { top: number; left: number };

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

/** The part of the window that can be seen: less than all of it while an on-screen keyboard is up or the page is zoomed. */
export function visibleArea(): Area {
  const seen = window.visualViewport;
  return {
    top: seen?.offsetTop ?? 0,
    left: seen?.offsetLeft ?? 0,
    width: Math.min(
      seen?.width ?? Infinity,
      document.documentElement.clientWidth,
    ),
    height: seen?.height ?? window.innerHeight,
  };
}

/** Just below `at`, or above it when only that side has room, and always inside `area`. A list taller than that gets `maxHeight`. */
export function placeList(at: Box, list: Size, area: Area) {
  const highest = area.top + MARGIN;
  const maxHeight = area.height - 2 * MARGIN;
  const height = Math.min(list.height, maxHeight);
  const below = at.bottom + GAP;
  const above = at.top - GAP - height;
  const lowest = highest + maxHeight - height;
  return {
    top: below > lowest && above >= highest ? above : Math.min(below, lowest),
    left: Math.max(
      area.left + MARGIN,
      Math.min(at.left, area.left + area.width - MARGIN - list.width),
    ),
    maxHeight,
  };
}
