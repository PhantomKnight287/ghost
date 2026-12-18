/** The SQLSTATE a failed query ended with; drizzle wraps the driver's error as the cause of its own. */
export function pgErrorCode(error: unknown) {
  const failed = error as { code?: string; cause?: { code?: string } };
  return failed.code ?? failed.cause?.code;
}
