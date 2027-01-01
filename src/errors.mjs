// Errors the browser may see. Anything else is logged on the server and shown as one plain line.
export class AppError extends Error {
  constructor(status, message, code = 'app') { super(message); this.status = status; this.code = code; }
}
export const publicMessage = (e) => (e instanceof AppError ? e.message : 'Something went wrong on the server. Try again.');
