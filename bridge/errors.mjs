export class ApiError extends Error {
  constructor(status, message, pending = false) {
    super(message)
    this.status = status
    this.pending = pending
  }
}
export function requireValue(condition, message, status = 400) {
  if (!condition) throw new ApiError(status, message)
}
