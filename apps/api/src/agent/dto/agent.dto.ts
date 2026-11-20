import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";
import { TrimString } from "../../common/validation/validation-options";
import { AgentAvailability } from "@solidchat/shared";

export class SendAgentMessageDto {
  @TrimString()
  @IsString()
  @IsNotEmpty({ message: "Pesan tidak boleh kosong." })
  // The inbox caps agent replies at 1000 characters; the extra room keeps a normal send from failing
  // while still stopping oversized requests made directly against the API.
  @MaxLength(1200)
  content!: string;

  @IsOptional()
  @IsUUID()
  clientMessageId?: string;
}

/** Multipart image/PDF upload from an agent: the caption is optional and may be empty. */
export class SendAgentImageDto {
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(1200)
  content?: string;

  @IsOptional()
  @IsUUID()
  clientMessageId?: string;
}

export class InternalNoteDto {
  @TrimString()
  @IsString()
  @IsNotEmpty({ message: "Catatan tidak boleh kosong." })
  content!: string;
}

export class TransferConversationDto {
  @IsOptional() @IsString() toAgentId?: string;
  @IsOptional() @IsString() toTeamId?: string;
}

export class UpdateAgentStatusDto {
  @IsIn(Object.values(AgentAvailability))
  availability!: string;
}

export class FindCrmCustomerByEmailDto {
  @IsEmail()
  email!: string;
}
