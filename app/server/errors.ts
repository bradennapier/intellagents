import type { ServerResponse } from 'node:http'
import { HttpStatus } from './constants'

export class RequestError extends Error {
  constructor(
    message: string,
    public readonly status: number = HttpStatus.BadRequest,
  ) {
    super(message)
  }
}

export function jsonResponse(res: ServerResponse, data: unknown, status: number = HttpStatus.Ok): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}
