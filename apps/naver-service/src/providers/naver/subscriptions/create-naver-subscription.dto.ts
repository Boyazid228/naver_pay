import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MoneyDto } from '../../../payments/dto/create-payment.dto.js';
import { INTERVAL_UNITS, type IntervalUnit } from './billing-period.js';

export class CreateNaverSubscriptionDto {
  /** The caller's subscription ID; repeating it returns the same subscription. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  subscriptionId: string;

  /** Non-identifying user key (Naver forbids personal data such as login IDs here). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  customerId: string;

  /**
   * Naver allows one active registration per user and productCode. Defaults to
   * `subscriptionId`, so a user can hold several subscriptions; set it to a plan
   * code to stop the same user subscribing to the same plan twice.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[\x21-\x7e]{1,100}$/)
  productCode?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  productName: string;

  /** Charged every period. KRW only, at least 10 won. */
  @ValidateNested()
  @Type(() => MoneyDto)
  amount: MoneyDto;

  @IsIn(INTERVAL_UNITS)
  interval: IntervalUnit;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  intervalCount?: number;

  /** First charge time (e.g. after a free trial). Default: right after registration. */
  @IsOptional()
  @IsISO8601()
  startAt?: string;

  /** Where Naver sends the user after registration: this service's `GET /webhooks/naver/recurrent`. */
  @IsUrl({ require_tld: false })
  returnUrl: string;
}

export class CancelNaverSubscriptionDto {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  reason?: string;
}
