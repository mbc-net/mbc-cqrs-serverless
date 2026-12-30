export type JsonRpcId = string | number

export interface JsonRpcErrorBody {
  jsonrpc: '2.0'
  id: JsonRpcId | null
  error: { code: number; message: string; data?: unknown }
}

export interface JsonRpcResultBody {
  jsonrpc: '2.0'
  id: JsonRpcId
  result: unknown
}

/** An HTTP response the module writes itself. `body` is absent for 202 and 404/405 without a JSON-RPC error. */
export interface McpHttpResponse {
  status: number
  body?: JsonRpcErrorBody | JsonRpcResultBody
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The request id to echo in an error, or null when the body has no usable id. */
export function responseId(body: unknown): JsonRpcId | null {
  if (!isPlainObject(body)) return null
  const id = body.id
  return typeof id === 'string' ||
    (typeof id === 'number' && Number.isInteger(id))
    ? id
    : null
}

export function errorResponse(
  status: number,
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: unknown,
): McpHttpResponse {
  return {
    status,
    body: {
      jsonrpc: '2.0',
      id,
      error: data === undefined ? { code, message } : { code, message, data },
    },
  }
}

export function resultResponse(
  id: JsonRpcId,
  result: unknown,
): McpHttpResponse {
  return { status: 200, body: { jsonrpc: '2.0', id, result } }
}
