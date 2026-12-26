import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { Injectable, Logger } from '@nestjs/common';

import { errorMessage } from '../../../lib/error-message.js';
import { runGit } from '../../../lib/git/exec/run-git.js';
import { listRefs } from '../../../lib/git/refs/list-refs.js';
import { headRef } from '../../../lib/git/tree/resolve-ref.js';
import { installCheckpoint } from '../../../lib/git/wal/install-checkpoint.js';
import { emptyIndex, type WalIndex } from '../../../lib/git/wal/wal.types.js';
import { SingleFlight } from '../../../lib/single-flight.js';
import { RepositoryStorageService } from '../repository-storage/repository-storage.service.js';
import { WalStoreService } from '../wal/wal-store.service.js';

const SEQ_MARKER = 'ghost-wal-seq';
// Opening a layer took 83 ms in production, whatever its size, in which about this much of a pack downloads.
const LAYER_COST_BYTES = 3 * 1024 * 1024;
const DEFAULT_BRANCH_PREFERENCE = ['refs/heads/main', 'refs/heads/master'];

/** Brings a cached bare repository up to the log. The cache is only ever behind it, so replay is forward-only: install the checkpoint if it reaches further, apply the packs past the cached sequence, then reconcile refs to the index snapshot. */
@Injectable()
export class RepositoryMaterializerService {
  private readonly logger = new Logger(RepositoryMaterializerService.name);
  private readonly inFlight = new SingleFlight<{
    index: WalIndex;
    defaultBranch: string | null;
  }>();
  /** The sequence and default branch HEAD was last settled for, per cache directory, so a current cache skips the check. */
  private readonly settledHeads = new Map<string, string>();

  constructor(
    private readonly store: WalStoreService,
    private readonly storage: RepositoryStorageService,
  ) {}

  /** The repository's cache directory, current with its log. Everything that hands a repository to git opens it this way. */
  async open(repository: { id: string; defaultBranch: string | null }) {
    const directory = await this.storage.getRepoPath(repository.id);
    await this.materialize(repository.id, directory, repository.defaultBranch);
    return directory;
  }

  async materialize(
    repoId: string,
    repoDirectory: string,
    defaultBranch: string | null,
  ): Promise<WalIndex> {
    const run = await this.inFlight.run(repoId, async () => ({
      index: await this.replay(repoId, repoDirectory, defaultBranch),
      defaultBranch,
    }));
    // A replay joined midway settled HEAD for the branch of the caller that started it.
    return run.defaultBranch === defaultBranch
      ? run.index
      : this.materialize(repoId, repoDirectory, defaultBranch);
  }

  /** Resolves once a replay in flight has finished, whatever its outcome, so its writes cannot land after the cache is removed. */
  async settle(repoId: string) {
    await this.inFlight.settle(repoId);
  }

  private async replay(
    repoId: string,
    repoDirectory: string,
    defaultBranch: string | null,
  ): Promise<WalIndex> {
    const started = performance.now();
    const stored = await this.store.readIndex(repoId);
    const indexRead = performance.now() - started;
    if (!stored) return emptyIndex();

    const { index } = stored;
    const cachedSeq = await this.readCachedSeq(repoDirectory);
    // The default branch changes without a push, so HEAD is checked even when the cache is current, unless this process already settled it for the same sequence and branch.
    if (cachedSeq >= index.seq) {
      const settled = `${index.seq}:${defaultBranch ?? ''}`;
      if (this.settledHeads.get(repoDirectory) !== settled) {
        await this.ensureHead(repoDirectory, index, defaultBranch);
        this.settledHeads.set(repoDirectory, settled);
      }
      return index;
    }

    const installing = performance.now();
    const checkpointSeq = await this.installCheckpoint(
      repoId,
      repoDirectory,
      index,
      cachedSeq,
    );
    const installed = performance.now() - installing;
    const startSeq = checkpointSeq ?? cachedSeq;

    let replayed = 0;
    let opening = 0;
    let indexing = 0;
    for (const [offset, layer] of index.layers.entries()) {
      const seq = index.compactedThroughSeq + offset + 1;
      if (seq <= startSeq) continue;

      // Pushes since 0034 store self-contained packs, but older layers may be thin, with deltas against objects from earlier layers, which is why replay must stay in sequence order.
      if (layer.size > 0) {
        const opened = performance.now();
        const input = await this.store.openEntryPack(repoId, layer.ulid);
        const indexed = performance.now();
        await runGit({
          args: ['index-pack', '--fix-thin', '--stdin'],
          gitDir: repoDirectory,
          input,
        });
        replayed++;
        opening += indexed - opened;
        indexing += performance.now() - indexed;
      }
    }

    await this.reconcileRefs(repoDirectory, index);
    await this.ensureHead(repoDirectory, index, defaultBranch);
    await writeFile(
      path.join(repoDirectory, SEQ_MARKER),
      `${index.seq}\n`,
      'utf8',
    );
    // Opening a layer is its two round trips to the store; indexing includes streaming the pack body, which index-pack reads as it goes.
    const ms = (value: number) => `${Math.round(value)}ms`;
    this.logger.log(
      `Materialized ${repoId} from seq ${cachedSeq} to ${index.seq} in ${ms(performance.now() - started)}: index read ${ms(indexRead)}, ${checkpointSeq === null ? '' : `checkpoint ${checkpointSeq} installed in ${ms(installed)}, `}${replayed} layers opened in ${ms(opening)} and indexed in ${ms(indexing)}`,
    );

    return index;
  }

  /** The sequence the cache holds every object of once the checkpoint is in, or null when there is none ahead of the cache or it could not be used: the layers still open the repository, only slower. */
  private async installCheckpoint(
    repoId: string,
    repoDirectory: string,
    { checkpoint, compactedThroughSeq, layers }: WalIndex,
    cachedSeq: number,
  ) {
    if (!checkpoint || cachedSeq >= checkpoint.seq) return null;
    const bytesOf = (from: number) =>
      layers
        .slice(from - compactedThroughSeq, checkpoint.seq - compactedThroughSeq)
        .reduce((total, { size }) => total + size, 0);
    // The layers' total stands in for the checkpoint's size, which the index does not hold and which is rarely larger. A cache only a little behind replays instead.
    if (
      bytesOf(cachedSeq) + (checkpoint.seq - cachedSeq) * LAYER_COST_BYTES <
      bytesOf(compactedThroughSeq)
    )
      return null;
    try {
      await installCheckpoint({
        gitDir: repoDirectory,
        packSha: checkpoint.packSha,
        open: (extension, signal) =>
          this.store.openCheckpoint(repoId, checkpoint, extension, signal),
      });
      return checkpoint.seq;
    } catch (error) {
      this.logger.warn(
        `Checkpoint ${checkpoint.seq} of ${repoId} was not used, replaying every layer: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  private async reconcileRefs(repoDirectory: string, index: WalIndex) {
    const existing = [...(await listRefs(repoDirectory)).keys()];
    const commands: string[] = [];

    for (const [ref, oid] of index.refs) {
      commands.push(`update ${ref} ${oid.toString('hex')}`);
    }
    for (const ref of existing) {
      if (!index.refs.has(ref)) commands.push(`delete ${ref}`);
    }

    if (commands.length > 0) {
      await runGit({
        args: ['update-ref', '--stdin'],
        gitDir: repoDirectory,
        input: Buffer.from(commands.join('\n') + '\n', 'utf8'),
      });
    }
  }

  /** HEAD follows the chosen default branch while it exists. Otherwise a HEAD naming a missing branch clones as empty, so it is pointed at a branch that actually exists. */
  private async ensureHead(
    repoDirectory: string,
    index: WalIndex,
    defaultBranch: string | null,
  ) {
    if (index.refs.size === 0) return;

    const current = await headRef(repoDirectory);

    const chosen = defaultBranch && `refs/heads/${defaultBranch}`;
    const target =
      [chosen, current, ...DEFAULT_BRANCH_PREFERENCE].find(
        (ref) => ref && index.refs.has(ref),
      ) ?? [...index.refs.keys()].find((ref) => ref.startsWith('refs/heads/'));
    if (!target || target === current) return;

    await runGit({
      args: ['symbolic-ref', 'HEAD', target],
      gitDir: repoDirectory,
    });
  }

  private async readCachedSeq(repoDirectory: string) {
    try {
      const raw = await readFile(path.join(repoDirectory, SEQ_MARKER), 'utf8');
      const seq = Number.parseInt(raw.trim(), 10);
      return Number.isInteger(seq) && seq >= 0 ? seq : 0;
    } catch {
      return 0;
    }
  }
}
