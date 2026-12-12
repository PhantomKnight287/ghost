import { SIDE_NAME, Side } from "./side";

const VERDICT_STATE_MAPPING = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  COMMENTED: "Commented",
} as const;

/** Starts every note Ghost Sync leaves about a link, so comment sync knows one by its body whatever login wrote it. */
const NOTE = "<!-- ghost-sync:note -->";

/** The note on a new copy that points readers at its original. */
export function syncedFromText(
  from: Side,
  fullName: string,
  number: number,
  url: string,
) {
  return `${NOTE}\nSynced from [${SIDE_NAME[from]}:${fullName}#${number}](${url})`;
}

/** The note on an original that points readers at its new copy. */
export function syncedToText(
  to: Side,
  fullName: string,
  number: number,
  url: string,
) {
  return `${NOTE}\nSynced to [${SIDE_NAME[to]}:${fullName}#${number}](${url})`;
}

/** Whether a comment is one of Ghost Sync's notes about a link, which stay on the side they were left on. */
export function isNote(body: string | null) {
  return body?.startsWith(NOTE) ?? false;
}

export function mergedText(side: Side) {
  return `Merged on ${SIDE_NAME[side]}`;
}

const marker =
  /^<!-- ghost-sync:from=(ghost|github) author=(\S+) -->\n\*\*@\S+\*\* on (?:Ghost|GitHub):\n\n/;

export function readMarker(body: string) {
  const match = marker.exec(body);
  if (!match) return { body, from: null, author: null };
  return {
    body: body.slice(match[0].length),
    from: match[1],
    author: match[2],
  };
}

export function verdictText(
  state: keyof typeof VERDICT_STATE_MAPPING,
  from: Side,
  author: string,
) {
  return `${VERDICT_STATE_MAPPING[state]} on ${SIDE_NAME[from]} by @${author}`;
}

export function withMarker(body: string, from: Side, author: string) {
  return `<!-- ghost-sync:from=${from} author=${author} -->
**@${author}** on ${SIDE_NAME[from]}:

${body}`;
}
