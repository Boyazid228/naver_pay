import type { ProviderName } from '@payments/core';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  IsUrl,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/** This standalone app only runs Naver. */
export const PROVIDER_NAMES = ['naver'] as const satisfies readonly ProviderName[];

export class MoneyDto {
  @IsInt()
  @IsPositive()
  amount: number;

  @IsString()
  @Length(3, 3)
  currency: string;
}

export class CreatePaymentDto {
  @IsIn(PROVIDER_NAMES)
  provider: ProviderName;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  orderId: string;

  @ValidateNested()
  @Type(() => MoneyDto)
  amount: MoneyDto;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  productName: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  customerId?: string;

  @IsOptional()
  @IsUrl({ require_tld: false })
  returnUrl?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, string>;
}
