import { type ArgumentsHost, Catch, type ExceptionFilter, HttpStatus } from '@nestjs/common';
import { PaymentError, type PaymentErrorCode } from '@payments/core';
import type { Response } from 'express';

const STATUS_BY_CODE: Record<PaymentErrorCode, HttpStatus> = {
  INVALID_REQUEST: HttpStatus.BAD_REQUEST,
  AUTHENTICATION_FAILED: HttpStatus.BAD_GATEWAY, // our credentials were rejected by the provider
  PAYMENT_DECLINED: HttpStatus.PAYMENT_REQUIRED,
  INSUFFICIENT_FUNDS: HttpStatus.PAYMENT_REQUIRED,
  DUPLICATE_ORDER: HttpStatus.CONFLICT,
  NOT_FOUND: HttpStatus.NOT_FOUND,
  ALREADY_CANCELLED: HttpStatus.CONFLICT,
  REFUND_NOT_ALLOWED: HttpStatus.CONFLICT,
  INVALID_SIGNATURE: HttpStatus.UNAUTHORIZED,
  PROVIDER_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  NOT_IMPLEMENTED: HttpStatus.NOT_IMPLEMENTED,
  UNKNOWN: HttpStatus.INTERNAL_SERVER_ERROR,
};

/** Turns the unified `PaymentError` into one HTTP error shape for every provider. */
@Catch(PaymentError)
export class PaymentErrorFilter implements ExceptionFilter {
  catch(error: PaymentError, host: ArgumentsHost): void {
    const status = STATUS_BY_CODE[error.code] ?? HttpStatus.INTERNAL_SERVER_ERROR;
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(status)
      .json({ statusCode: status, code: error.code, provider: error.provider, message: error.message, retryable: error.retryable });
  }
}
