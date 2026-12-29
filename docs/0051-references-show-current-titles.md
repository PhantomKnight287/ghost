# 0051 — A reference shows the current title of what it names

**Status:** adopted

## Decision

`#123` and `owner/repo#123` in a description, comment, review, release or preview show the title of the issue or pull request before the number, with an icon for its kind and state.

- **The server looks titles up before it sends the page.** `ReferencedThreads` wraps the page of an issue, pull request, release or issue form, collects what its texts mention, asks `GET /api/references` for up to 50 at a time and 200 in all, and hands the answers to the browser. The titles are there from the first paint.
- **The browser looks up the rest**: previews, check output that is opened, references past the first 200, and anything the server's lookup failed on. Those show as typed until the title arrives. Everything asked for at once shares one request.
- **What the reader cannot see is left out of the answer**, exactly as what does not exist. The page then keeps what was typed, so neither a private title nor the fact that a number is taken shows.
- **Titles are never stored with the text.** A rename shows everywhere at once, and a title follows the reader's access, not the author's.
- **Only a link that leads to what it names gets a title.** An author can write the same markup by hand, so the page checks the link against the reference.

## Why

A bare number has to be opened to learn what it is about. GitHub shows the title only when the reference is in a list item, and otherwise in a hover card. Ghost shows it everywhere, as asked for in #379.

A lookup in the browser alone would have covered every case with less code, but the text then changes after the page loads and the paragraph reflows.

## Consequences

- A page that mentions anything waits for one more API call before it is sent.
- A reference links to `/issues/<number>` until its title is known, then to `/pull/<number>` for a pull request.
- A page left open keeps the titles it has until the reader comes back to it, when it looks again.
- Files such as a README link no references, so they show no titles.
