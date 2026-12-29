# 0049 — Stored secrets are encrypted with data keys, which a master key wraps

**Status:** adopted

## Decision

Each repository and each organization that has secrets gets a **data key**, a random 256-bit key in its `data_key` row. The row holds the key encrypted, or **wrapped**, with the **master key** from `SECRETS_MASTER_KEY`. `SecretEncryptionService` is the only code that encrypts or decrypts a secret.

- **AES-256-GCM with a fresh nonce every time**, for secrets and data keys alike, in the format webhook secrets already use.
- **A ciphertext is bound to its place** through GCM's additional authenticated data: the owner's id, the secret's scope and its name for a secret, the owner's id for a data key. A row copied to another owner, scope or name does not decrypt. The scope says what kind of secret it is, so a later kind, such as an environment's, cannot be swapped with a repository's of the same name. Ids survive a rename or a transfer, so secrets survive both too.
- **A data key names the master key that wrapped it**, by the first 16 hex digits of that key's SHA-256. The id is derived, so nobody has to number keys.
- **Rotation rewraps data keys and touches no secret.** `SECRETS_MASTER_KEY_PREVIOUS` holds the old key while `rotate-master-key.js` runs. Each data key moves in one update, so a run that stops halfway leaves every key readable, and the next run finishes the rest.
- **Without a master key, saving a secret answers 503** and names the variable to set. Nothing is stored unencrypted. A master key that is set but malformed stops the API from starting, rather than counting as missing.

## Why

`WEBHOOK_SECRET_KEY` encrypts webhook secrets directly, and a stored secret does not say which key sealed it. Changing that key breaks every webhook, so nobody can replace it after a leak.

An envelope does not make a stolen database safer than direct encryption would: whoever holds the database and the master key reads everything either way. It lets the master key change without decrypting a single secret, and it keeps what the master key has to encrypt down to 32 bytes a row, which a KMS could take over later.

## Alternatives rejected

- **A data key per secret.** Every table with secrets would then hold wrapped keys, and the rotation would have to know each of them. One key per owner keeps the rotation to one table, whatever stores secrets later.
- **Direct encryption with a key id on each secret.** It allows rotation too, but only by decrypting and rewriting every secret.
- **A KMS.** A self-hosted Ghost would need another service to run.

## Consequences

- Losing the master key loses every secret. It belongs in the same backup as the rest of `.env`. An owner whose data key it wrapped cannot save new secrets either, until an administrator deletes that `data_key` row. Ghost never replaces the row itself, because a master key that is only misconfigured would then destroy secrets that are still recoverable.
- Everyone who can read the master key and the database can read every secret. `docker/compose.yaml` passes `.env` to most services, so it blanks the master key for all of them except `api`, which in turn keeps it out of the environment of the git and zoekt processes it starts.
- While a deploy replaces several API instances during a rotation, one still on the old configuration cannot open a data key created or rewrapped with the new master key. Run the script after every instance has restarted.
- **Rotation does not undo a leak.** Whoever had the master key and the database has the data keys, which a rotation keeps. The `data_key` rows then have to be deleted and every secret replaced where it was issued. Saving the first new value creates a new data key. Encrypting the old values again would protect nothing, so there is no command for it.
- Webhook secrets keep `WEBHOOK_SECRET_KEY`. `apps/delivery` decrypts those in Go, so moving them is a change of its own.
