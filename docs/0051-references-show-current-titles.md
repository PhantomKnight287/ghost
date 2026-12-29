# 0051 — A reference shows the current title of what it names

**Status:** adopted

## Decision

`#123` and `owner/repo#123` in a description, comment, review, release or preview show the title of the issue or pull request before the number, with an icon for its kind and state.

- **The browser looks titles up.** The server renders the reference as it was typed, and `ReferenceLink` replaces it once the title arrives. Every reference on the page goes out in one `GET /api/references`, up to 50 at a time.
- **What the reader cannot see is left out of the answer**, exactly as what does not exist. The page then keeps what was typed, so neither a private title nor the fact that a number is taken shows.
- **Titles are never stored with the text.** A rename shows everywhere at once, and a title follows the reader's access, not the author's.
- **Only a link that leads to what it names gets a title.** An author can write the same markup by hand, so the page checks the link against the reference.

## Why

A bare number has to be opened to learn what it is about. GitHub shows the title only when the reference is in a list item, and otherwise in a hover card. Ghost shows it everywhere, as asked for in #379.

Looking titles up while rendering on the server would avoid the text changing after load, but comments and previews render in the browser too, so both paths would be needed.

## Consequences

- A paragraph with references can reflow when their titles arrive, and without JavaScript the numbers stay bare.
- A page left open keeps the titles it has until the reader comes back to it, when it looks again.
- Files such as a README link no references, so they show no titles.
