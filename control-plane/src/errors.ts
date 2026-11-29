export class HubError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly details?: string[],
    readonly nodes?: string[],
  ) {
    super(message);
  }
}
