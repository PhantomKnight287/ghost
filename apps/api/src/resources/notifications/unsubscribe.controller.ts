import { Controller, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { SignInOptional } from '../../auth/api-key-auth.guard.js';
import { ErrorResponseDTO } from '../../domain/http.js';
import { UnsubscribeService } from '../../services/notifications/unsubscribe.service.js';

@Controller('notifications/unsubscribe')
@ApiTags('Notifications')
export class UnsubscribeController {
  constructor(private readonly unsubscriptions: UnsubscribeService) {}

  @Post()
  @SignInOptional()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Turn off the email a token came with',
    description:
      'What the `List-Unsubscribe` header of a notification email points at, called by mail clients without signing in.',
  })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ type: ErrorResponseDTO })
  unsubscribe(@Query('token') token: string): Promise<void> {
    return this.unsubscriptions.unsubscribe(token ?? '');
  }
}
