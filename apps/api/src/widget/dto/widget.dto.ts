import { Type } from "class-transformer";
import { IsEmail, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";
import { TrimString } from "../../common/validation/validation-options";
import { MessageType } from "@solidchat/shared";

class UtmDto {
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() medium?: string;
  @IsOptional() @IsString() campaign?: string;
}

class DeviceDto {
  @IsOptional() @IsString() timezone?: string;
  @IsOptional() @IsInt() screenWidth?: number;
  @IsOptional() @IsInt() screenHeight?: number;
}

export class CreateWidgetSessionDto {
  @IsString()
  siteId!: string;

  @IsString()
  @MaxLength(128)
  visitorId!: string;

  @IsOptional() @IsString() @MaxLength(2048) pageUrl?: string;
  @IsOptional() @IsString() @MaxLength(256) pageTitle?: string;
  @IsOptional() @IsString() @MaxLength(8) language?: string;
  @IsOptional() @IsString() @MaxLength(2048) referrer?: string;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UtmDto)
  utm?: UtmDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => DeviceDto)
  device?: DeviceDto;
}

export class SendWidgetMessageDto {
  // The widget caps customer messages at 512 characters; the extra room keeps a normal send
  // from failing while still stopping oversized requests made directly against the API.
  @TrimString()
  @IsString()
  @IsNotEmpty({ message: "Pesan tidak boleh kosong." })
  @MaxLength(600)
  content!: string;

  @IsOptional()
  @IsIn([MessageType.TEXT, MessageType.IMAGE, MessageType.FILE, MessageType.QUICK_REPLY])
  messageType?: string;

  @IsOptional()
  @IsUUID()
  clientMessageId?: string;
}

/** Multipart image/PDF upload: the caption is optional and may be empty. */
export class SendWidgetImageDto {
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(600)
  content?: string;

  @IsOptional()
  @IsIn([MessageType.TEXT, MessageType.IMAGE, MessageType.FILE, MessageType.QUICK_REPLY])
  messageType?: string;

  @IsOptional()
  @IsUUID()
  clientMessageId?: string;
}

export class RequestAgentDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

export class WidgetFeedbackDto {
  @IsInt()
  @Min(1)
  @Max(5)
  score!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class IdentifyDto {
  @IsString()
  identityToken!: string;
}

/** Submitted from the widget's Ticket Form fallback, shown instead of the pre-chat form while the org is OFFLINE. */
export class CreateWidgetTicketDto {
  @IsString()
  @MaxLength(120)
  name!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MaxLength(30)
  phone!: string;

  @IsString()
  @MaxLength(200)
  subject!: string;

  @IsString()
  @MinLength(5)
  description!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;
}
