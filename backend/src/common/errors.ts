import type { ErrorDetail } from '../helpers/response.ts';

/** Throw this anywhere; the server turns it into the unified error response. */
export class HttpError extends Error {
  statusCode: number;
  code: string;
  details: ErrorDetail[];
  constructor(statusCode: number, code: string, message: string, details: ErrorDetail[] = []) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details: ErrorDetail[] = [], code = 'VALIDATION_ERROR') => new HttpError(400, code, message, details);
export const unauthorized = (code = 'UNAUTHORIZED', message = 'Authentication required') => new HttpError(401, code, message);
export const forbidden = (code = 'FORBIDDEN', message = 'You do not have permission to do this') => new HttpError(403, code, message);
export const notFound = (what = 'Resource') => new HttpError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code: string, message: string) => new HttpError(409, code, message);
