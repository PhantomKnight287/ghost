import { Controller, Get, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { OptionalAuth } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';
import { finished, type Readable } from 'node:stream';

import { GitService, type GitTransportResponse } from './git.service.js';
import type { GitAuthorizedRequest, GitPackRequest } from './types.js';
import { RequireAppPermission } from '../lib/apps/app-permission.js';
import { gitContentsLevel } from '../lib/git/git-push.js';

@RequireAppPermission({ contents: gitContentsLevel })
@Controller(':username/:repo')
@ApiExcludeController()
@OptionalAuth()
export class GitController {
  constructor(private readonly gitService: GitService) {}

  @Get('info/refs')
  async infoRefs(
    @Query('service') service: string,
    @Req() req: GitAuthorizedRequest,
    @Res() res: Response,
  ) {
    this.send(
      res,
      await this.gitService.advertiseRefs({
        repository: req.repository,
        service,
        protocol: req.get('git-protocol'),
      }),
    );
  }

  @Post('git-upload-pack')
  async uploadPack(
    @Req() req: GitPackRequest & GitAuthorizedRequest,
    @Res() res: Response,
  ) {
    this.send(
      res,
      await this.gitService.uploadPack({
        repository: req.repository,
        body: req.gitBody,
        protocol: req.get('git-protocol'),
      }),
    );
  }

  @Post('git-receive-pack')
  async receivePack(
    @Req() req: GitPackRequest & GitAuthorizedRequest,
    @Res() res: Response,
  ) {
    this.send(
      res,
      await this.gitService.receivePack({
        repository: req.repository,
        body: req.gitBody,
        pushedBy: req.actor?.userId ?? null,
        apiKeyId: req.apiKeyId ?? null,
      }),
      // The log has the push already, so git replays it to the end, and what follows a push waits for that.
      (reply) => reply.unpipe().resume(),
    );
  }

  private send(
    res: Response,
    { headers, body }: GitTransportResponse,
    /** What becomes of a reply whose client went away. */
    abandon: (body: Readable) => void = (reply) => reply.destroy(),
  ) {
    res.set(headers);
    // A reply that breaks off has to break the connection, or the client waits for the rest forever. `finished` also hears of one that failed before it got here.
    finished(body, { writable: false }, (error) => {
      if (error) res.destroy();
    });
    if (res.destroyed) return abandon(body);
    res.once('close', () => {
      if (!res.writableFinished) abandon(body);
    });
    body.pipe(res);
  }
}
