/** What a failed action does for a page that may be stale, such as a stack that changed in another tab: say what the API said, then show the page as it is now. */
export function onActionFailure(
  fallback: string,
  showError: (message: string) => void,
  refresh: () => void,
) {
  return ({ error }: { error: { serverError?: string } }) => {
    showError(error.serverError ?? fallback);
    refresh();
  };
}
