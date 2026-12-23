/** No usable login on this machine. Every tier of the Doubao mode needs one. */
export class NotLoggedInError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotLoggedInError'
  }
}
