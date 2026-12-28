/** A user-facing, serializable failure raised by the card-note service. */
export class NotesError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'NotesError'
    this.code = code
    this.details = details
  }
}
