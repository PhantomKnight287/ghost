import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Put,
  Session,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { ErrorResponseDTO } from '../../domain/http.js';
import {
  ListNotificationAddressesResponseDTO,
  NotificationSettingsDTO,
  SetNotificationAddressRequestDTO,
  UpdateNotificationSettingsRequestDTO,
} from './dto/notification-settings.dto.js';
import { NotificationSettingsService } from './notification-settings.service.js';

@Controller('notifications/settings')
@ApiTags('Notifications')
@ApiUnauthorizedResponse({ type: ErrorResponseDTO })
export class NotificationSettingsController {
  constructor(private readonly settings: NotificationSettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Read the notification settings' })
  @ApiOkResponse({ type: NotificationSettingsDTO })
  get(@Session() session: UserSession): Promise<NotificationSettingsDTO> {
    return this.settings.get(session.user.id);
  }

  @Patch()
  @ApiOperation({
    summary: 'Change the notification settings',
    description: 'Changes what is given and leaves the rest.',
  })
  @ApiOkResponse({ type: NotificationSettingsDTO })
  @ApiBadRequestResponse({ type: ErrorResponseDTO })
  update(
    @Body() body: UpdateNotificationSettingsRequestDTO,
    @Session() session: UserSession,
  ): Promise<NotificationSettingsDTO> {
    return this.settings.update(session.user.id, body);
  }

  @Get('addresses')
  @ApiOperation({ summary: 'List where each organization’s email goes' })
  @ApiOkResponse({ type: ListNotificationAddressesResponseDTO })
  addresses(
    @Session() session: UserSession,
  ): Promise<ListNotificationAddressesResponseDTO> {
    return this.settings.addresses(session.user.id);
  }

  @Put('addresses/:organization')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Choose where an organization’s email goes' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  @ApiUnprocessableEntityResponse({ type: ErrorResponseDTO })
  setAddress(
    @Param('organization') organization: string,
    @Body() body: SetNotificationAddressRequestDTO,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.settings.setAddress(
      session.user.id,
      organization,
      body.emailId,
    );
  }
}
