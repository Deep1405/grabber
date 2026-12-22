export class AppError extends Error {
  /**
   * @param {string} code stable machine-readable code
   * @param {string} message safe to show to the user
   * @param {{status?: number, hint?: string, retryAfter?: number, cause?: unknown}} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.code = code;
    this.status = options.status ?? 400;
    this.hint = options.hint;
    this.retryAfter = options.retryAfter;
    this.expose = true;
  }
}

export function isAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || error?.code === 'GRABBER_ABORTED';
}

export function toAppError(error, fallback = {}) {
  if (error instanceof AppError) return error;
  if (isAbortError(error)) {
    return new AppError('cancelled', 'The request was cancelled.', { status: 499 });
  }
  const code = error?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new AppError('source_unreachable', 'That website could not be found. Check the address and try again.', { status: 502, cause: error });
  }
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EPIPE') {
    return new AppError('source_unreachable', 'The source website could not be reached. It may be down or blocking requests.', { status: 502, cause: error });
  }
  if (code === 'ETIMEDOUT' || code === 'GRABBER_TIMEOUT' || /timed? ?out/i.test(error?.message || '')) {
    return new AppError('timeout', 'The source website took too long to respond.', { status: 504, hint: 'Try again, or pick a smaller file.', cause: error });
  }
  if (code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return new AppError('tls_error', "The source website's HTTPS certificate could not be verified, so Grabber stopped.", { status: 502, cause: error });
  }
  return new AppError(fallback.code || 'internal_error', fallback.message || 'Something went wrong on the Grabber server.', {
    status: fallback.status || 500,
    cause: error,
  });
}
