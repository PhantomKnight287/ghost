/** The environment for git and zoekt, which parse untrusted repositories and so are not handed the master keys (docs/0049). */
export function subprocessEnv() {
  const env = { ...process.env };
  delete env.SECRETS_MASTER_KEY;
  delete env.SECRETS_MASTER_KEY_PREVIOUS;
  return env;
}
