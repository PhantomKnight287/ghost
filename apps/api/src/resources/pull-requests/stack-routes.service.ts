import { Injectable } from '@nestjs/common';

import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import { StacksService, type StackRow } from './stacks.service.js';

/** The stack routes of Ghost's own API: a repository named by its owner and slug, over the same rules the GitHub-compatible routes use. */
@Injectable()
export class StackRoutesService {
  constructor(
    private readonly access: RepositoryAccessService,
    private readonly stacks: StacksService,
  ) {}

  async get(p: {
    username: string;
    repo: string;
    requesterId?: string;
    stackNumber: number;
  }) {
    const { id } = await this.access.authorize(p);
    return this.view(
      await this.stacks.get({ repositoryId: id, stackNumber: p.stackNumber }),
    );
  }

  async create(p: {
    username: string;
    repo: string;
    requesterId: string;
    numbers: number[];
  }) {
    const { id } = await this.access.authorize({ ...p, operation: 'write' });
    return this.view(
      await this.stacks.create({
        repositoryId: id,
        actorId: p.requesterId,
        numbers: p.numbers,
      }),
    );
  }

  async add(p: {
    username: string;
    repo: string;
    requesterId: string;
    stackNumber: number;
    numbers: number[];
  }) {
    const { id } = await this.access.authorize({ ...p, operation: 'write' });
    return this.view(
      await this.stacks.add({
        repositoryId: id,
        actorId: p.requesterId,
        stackNumber: p.stackNumber,
        numbers: p.numbers,
      }),
    );
  }

  /** Null once no entry is left and the stack is gone. */
  async unstack(p: {
    username: string;
    repo: string;
    requesterId: string;
    stackNumber: number;
  }) {
    const { id } = await this.access.authorize({ ...p, operation: 'write' });
    const left = await this.stacks.unstack({
      repositoryId: id,
      actorId: p.requesterId,
      stackNumber: p.stackNumber,
    });
    return left && this.view(left);
  }

  private view(stack: StackRow) {
    return {
      number: stack.number,
      baseRef: stack.baseRef,
      open: stack.open,
      entries: stack.entries.map((entry) => ({
        number: entry.number,
        title: entry.title,
        state: entry.state,
        merged: entry.merged,
        draft: entry.draft,
        authorUsername: entry.authorLogin,
        baseRef: entry.baseRef,
        headRef: entry.headRef,
        position: entry.position,
      })),
    };
  }
}
