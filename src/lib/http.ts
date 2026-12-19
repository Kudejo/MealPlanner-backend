import type { ErrorRequestHandler, Request, RequestHandler } from 'express';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, message, details);
export const unauthorized = (message = 'Authentication required') => new HttpError(401, message);
export const forbidden = (message: string) => new HttpError(403, message);
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`);
export const conflict = (message: string) => new HttpError(409, message);
export const gone = (message: string) => new HttpError(410, message);

/** Parses input with Zod. The error handler turns failures into 400 responses. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  return schema.parse(input ?? {});
}

/** Reads a path parameter that the route pattern guarantees is there. */
export function param(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string') throw new Error(`Route has no :${name} parameter`);
  return value;
}

/** For PATCH bodies: rejects an object in which no known field was sent. */
export const hasChanges = (body: object): boolean =>
  Object.values(body).some((value) => value !== undefined);
export const NO_CHANGES = 'At least one field is required';

export const routeNotFound: RequestHandler = () => {
  throw notFound('Route');
};

// Express recognises error handlers by their four parameters.
export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  let status = 500;
  let message = 'Internal server error';
  let details: unknown = null;

  if (err instanceof HttpError) {
    ({ status, message, details } = err);
  } else if (err instanceof z.ZodError) {
    status = 400;
    message = 'Validation failed';
    details = err.issues;
  } else if (err instanceof Error && 'expose' in err && err.expose === true && 'status' in err) {
    // Raised by Express itself: malformed JSON, oversized body, bad URL encoding.
    status = Number(err.status);
    message = err instanceof SyntaxError ? 'Malformed JSON body' : err.message;
  } else {
    console.error(err);
  }
  res.status(status).json({ error: { message, details } });
};
