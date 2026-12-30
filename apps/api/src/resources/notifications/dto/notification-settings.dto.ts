import { schema } from '@ghost/db';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsTimeZone,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const digests = schema.emailDigest.enumValues;

export class NotificationSettingsDTO {
  @ApiProperty({
    enum: schema.emailReasons,
    isArray: true,
    description:
      'Why the viewer may be emailed. `participating` covers threads they took part in; `watching` covers the rest of what they follow, where the watch or subscription does not say.',
  })
  @IsIn(schema.emailReasons, { each: true })
  @ArrayUnique()
  @IsArray()
  emailReasons: (typeof schema.emailReasons)[number][];

  @ApiProperty({
    enum: schema.emailEvents,
    isArray: true,
    description:
      'What they are emailed about on what they follow. Being assigned, mentioned or asked for a review is always covered by `emailReasons` alone.',
  })
  @IsIn(schema.emailEvents, { each: true })
  @ArrayUnique()
  @IsArray()
  emailEvents: (typeof schema.emailEvents)[number][];

  @ApiProperty({
    enum: digests,
    description:
      'Gathers email about what they watch into one summary. Everything else is sent at once.',
  })
  @IsIn(digests)
  digest: (typeof digests)[number];

  @ApiProperty({
    minimum: 0,
    maximum: 23,
    description: 'The hour a daily digest is sent, in `timeZone`.',
  })
  @IsInt()
  @Min(0)
  @Max(23)
  digestHour: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: 23,
    nullable: true,
    description:
      'The hour quiet hours start, in `timeZone`. Email is held until they end. Set together with `quietEnd`; null for none.',
  })
  @IsInt()
  @Min(0)
  @Max(23)
  @IsOptional()
  quietStart: number | null;

  @ApiProperty({ type: Number, minimum: 0, maximum: 23, nullable: true })
  @IsInt()
  @Min(0)
  @Max(23)
  @IsOptional()
  quietEnd: number | null;

  @ApiProperty({ example: 'Europe/Berlin' })
  @IsTimeZone()
  timeZone: string;

  @ApiProperty({ description: 'Watch every repository the viewer creates.' })
  @IsBoolean()
  autoWatchCreated: boolean;

  @ApiProperty({
    description:
      'Watch every repository the viewer gains by accepting an invitation or through a team.',
  })
  @IsBoolean()
  autoWatchJoined: boolean;
}

export class UpdateNotificationSettingsRequestDTO extends PartialType(
  NotificationSettingsDTO,
  { skipNullProperties: false },
) {}

export class NotificationAddressDTO {
  @ApiProperty({ example: 'acme' })
  @IsString()
  organization: string;

  @ApiProperty()
  @IsString()
  organizationName: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Which of the viewer’s extra addresses this organization’s repositories email. Null for the account’s.',
  })
  @IsString()
  @IsOptional()
  emailId: string | null;
}

export class ListNotificationAddressesResponseDTO {
  @ApiProperty({
    type: [NotificationAddressDTO],
    description: 'One per organization the viewer belongs to, by name.',
  })
  @ValidateNested({ each: true })
  @Type(() => NotificationAddressDTO)
  addresses: NotificationAddressDTO[];
}

export class SetNotificationAddressRequestDTO {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'A verified extra address, or null for the account’s.',
  })
  @IsNotEmpty()
  @IsString()
  @ValidateIf((body: SetNotificationAddressRequestDTO) => body.emailId !== null)
  emailId: string | null;
}
