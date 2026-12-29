/**
 * Rewraps every data key with SECRETS_MASTER_KEY, reading those that SECRETS_MASTER_KEY_PREVIOUS wrapped (0049). Safe beside a running API and safe to rerun: each data key is rewrapped in one update, and an API with both master keys configured reads every data key throughout.
 * node dist/scripts/rotate-master-key.js, after `nest build`
 */
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';

import { DatabaseModule } from '../database/database.module.js';
import { LOST_MASTER_KEY_GUIDE } from '../lib/encryption/encryption.errors.js';
import { errorMessage } from '../lib/error-message.js';
import { MasterKeyRotationService } from '../services/encryption/master-key-rotation.service.js';
import { MasterKeysService } from '../services/encryption/master-keys.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      expandVariables: true,
      envFilePath: ['.env.local', '.env', '../../.env'],
    }),
    DatabaseModule,
  ],
  providers: [MasterKeyRotationService, MasterKeysService],
})
class RotateModule {}

const app = await NestFactory.createApplicationContext(RotateModule, {
  logger: ['warn', 'error'],
});
const rotation = app.get(MasterKeyRotationService);
const masterKeys = app.get(MasterKeysService);

const stale = await rotation.staleKeys().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
for (const key of stale.filter((key) => masterKeys.has(key.masterKeyId)))
  try {
    await rotation.rewrap(key);
  } catch (error) {
    console.error(
      `The data key of ${key.repositoryId ?? key.organizationId} was not rewrapped: ${errorMessage(error)}`,
    );
  }

// Read again, so a key that an API still on the old configuration created meanwhile counts too.
const left = await rotation.staleKeys();
const unreadable = left.filter((key) => !masterKeys.has(key.masterKeyId));
const retryable = left.length - unreadable.length;
if (retryable)
  console.log(
    `${retryable} data keys still need SECRETS_MASTER_KEY_PREVIOUS. Keep it set and run this again.`,
  );
// Left by an earlier rotation that never finished. Running this again cannot help until their master key is configured.
for (const id of new Set(unreadable.map((key) => key.masterKeyId)))
  console.log(
    `${unreadable.filter((key) => key.masterKeyId === id).length} data keys are wrapped with master key ${id}, which is not configured. ${retryable ? 'Once the data keys above are rewrapped, set' : 'Set'} SECRETS_MASTER_KEY_PREVIOUS to that key, restart the API and run this again. If that key is lost, see ${LOST_MASTER_KEY_GUIDE}`,
  );
if (!left.length)
  console.log(
    `${stale.length} data keys rewrapped. SECRETS_MASTER_KEY_PREVIOUS can be removed.`,
  );
await app.close();
if (left.length) process.exitCode = 1;
