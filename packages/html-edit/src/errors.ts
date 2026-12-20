/** Error whose message is safe to send back to the extension as-is. */
export class FroedeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FroedeError";
  }
}
