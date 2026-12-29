/** The text a browser would show of `html`, for tests. */
export async function textOf(html: string) {
  let text = "";
  await new HTMLRewriter()
    .onDocument({
      text: (chunk) => {
        text += chunk.text;
      },
    })
    .transform(new Response(html))
    .text();
  return text;
}
