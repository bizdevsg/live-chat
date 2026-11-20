import type { ValidationPipeOptions } from "@nestjs/common";
import { Transform } from "class-transformer";

/**
 * Global ValidationPipe options (shared by main.ts and the DTO tests).
 *
 * `enableImplicitConversion` is intentionally OFF (SC-006/SC-065): with it on, class-transformer
 * coerced `content: {}` into the string "[object Object]" and `clientMessageId: 123` into "123",
 * and both then passed `@IsString()`. Query DTOs that need numbers declare `@Type(() => Number)`;
 * `@Query("x") x: number` style params are still converted by Nest itself.
 */
export const GLOBAL_VALIDATION_PIPE_OPTIONS: ValidationPipeOptions = {
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
};

/** Trims strings and leaves any other type untouched so `@IsString()` can reject it. */
export function TrimString() {
  return Transform(({ value }) => (typeof value === "string" ? value.trim() : value));
}
