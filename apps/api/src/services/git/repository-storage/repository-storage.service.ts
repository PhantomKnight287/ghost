import { Injectable } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { runGit } from '../../../lib/git/exec/run-git.js';
import { SingleFlight } from '../../../lib/single-flight.js';
import { InvalidRepositoryPathError } from '../../../lib/repositories/repositories.errors.js';

const CACHE_ROOT = path.join(os.tmpdir(), 'ghost');

@Injectable()
export class RepositoryStorageService {
  private readonly opening = new SingleFlight<string>();

  /** Local cache directory for a repository. Keyed by the row id so renaming a user or a repository never moves the cache or orphans its log. */
  async getRepoPath(repositoryId: string) {
    const dir = this.pathFor(repositoryId);
    // A page opens its repository several times at once. Two inits fail on each other's lock, and HEAD appears before an init is done, so whoever comes meanwhile waits for it.
    return this.opening.run(repositoryId, async () => {
      // A directory left without HEAD by a failed or interrupted init is initialised again rather than trusted.
      if (!existsSync(path.join(dir, 'HEAD'))) {
        // git init makes the repository's own directory but not the cache root above it.
        await mkdir(dir, { recursive: true });
        // Named here, since git's own default is `master` on most servers and a first push to `main` would leave HEAD on nothing.
        await runGit({
          args: ['init', '--quiet', '--bare', '--initial-branch=main'],
          gitDir: dir,
        });
      }
      return dir;
    });
  }

  async remove(repositoryId: string) {
    // ponytail: a concurrent getRepoPath can re-init the directory mid-removal (ENOTEMPTY); rm retries, but a re-init that lands after it leaves an empty cache behind until the next purge.
    await rm(this.pathFor(repositoryId), {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
  }

  private pathFor(repositoryId: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(repositoryId)) {
      throw new InvalidRepositoryPathError(`bad repository id`);
    }
    return path.join(CACHE_ROOT, `${repositoryId}.git`);
  }
}
