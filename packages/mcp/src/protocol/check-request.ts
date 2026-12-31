import { classifyWithSdk, matchesRequestSchema } from './classify'
import { MCP_ERROR_CODES } from './error-codes'
import { decodeHeaderValue } from './headers'
import {
  errorResponse,
  isPlainObject,
  JsonRpcId,
  McpHttpResponse,
  responseId,
} from './json-rpc'
import {
  CLIENT_NOTIFICATIONS,
  McpMethod,
  PROTOCOL_VERSION_META_KEY,
  SUPPORTED_METHODS,
  SUPPORTED_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from './methods'

export interface McpProtocolInput {
  /** Raw `MCP-Protocol-Version` header value, if present */
  protocolVersionHeader: string | undefined
  /** Raw `Mcp-Method` header value, if present */
  mcpMethodHeader: string | undefined
  /** Raw `Mcp-Name` header value, if present */
  mcpNameHeader: string | undefined
  /** Parsed JSON body */
  body: unknown
}

export type McpProtocolCheck =
  | {
      kind: 'response'
      response: McpHttpResponse
      /** Set when an SDK classifier result that the module does not map decided the response */
      classifier?: { rung: string; cell: string }
    }
  | {
      kind: 'request'
      id: JsonRpcId
      method: McpMethod
      params: Readonly<Record<string, unknown>>
    }

function reject(
  status: number,
  body: unknown,
  code: number,
  message: string,
  data?: unknown,
): Extract<McpProtocolCheck, { kind: 'response' }> {
  return {
    kind: 'response',
    response: errorResponse(status, responseId(body), code, message, data),
  }
}

/**
 * Validates the protocol layer of a POSTed MCP request (request handling
 * step 4): the request object, the protocol headers, the method and `params`,
 * in that order. The first failing check decides the response.
 */
export function checkMcpRequest(input: McpProtocolInput): McpProtocolCheck {
  const { body } = input
  const sdk = classifyWithSdk(input)

  // (1) Request object. The SDK classifier routes a batch without `_meta`
  // and a posted response to its legacy path, so these are checked here.
  if (
    Array.isArray(body) ||
    !isPlainObject(body) ||
    typeof body.method !== 'string'
  )
    return reject(
      400,
      body,
      MCP_ERROR_CODES.invalidRequest,
      'Invalid Request: expected a single JSON-RPC request or notification',
    )
  if (sdk.kind === 'reject' && sdk.rung === 'jsonrpc-shape')
    return reject(
      400,
      body,
      MCP_ERROR_CODES.invalidRequest,
      'Invalid Request: not a valid JSON-RPC 2.0 message',
    )
  const method = body.method

  // (2) Protocol headers, compared with body fields that are present and
  // well formed. The module does not rely on the classifier here, because the
  // classifier checks the envelope first and an invalid envelope would hide a
  // mismatch.
  if (input.protocolVersionHeader === undefined)
    return reject(
      400,
      body,
      MCP_ERROR_CODES.headerMismatch,
      'Header mismatch: MCP-Protocol-Version is required',
    )
  const version = decodeHeaderValue(input.protocolVersionHeader)
  if (version !== SUPPORTED_PROTOCOL_VERSION)
    return reject(
      400,
      body,
      MCP_ERROR_CODES.unsupportedVersion,
      'Unsupported protocol version',
      {
        supported: [...SUPPORTED_PROTOCOL_VERSIONS],
        ...(version === undefined ? {} : { requested: version }),
      },
    )
  if (input.mcpMethodHeader === undefined)
    return reject(
      400,
      body,
      MCP_ERROR_CODES.headerMismatch,
      'Header mismatch: Mcp-Method is required',
    )
  if (method === 'tools/call' && input.mcpNameHeader === undefined)
    return reject(
      400,
      body,
      MCP_ERROR_CODES.headerMismatch,
      'Header mismatch: Mcp-Name is required for tools/call',
    )
  const params = isPlainObject(body.params) ? body.params : undefined
  const meta = params && isPlainObject(params._meta) ? params._meta : undefined
  const bodyVersion = meta?.[PROTOCOL_VERSION_META_KEY]
  if (typeof bodyVersion === 'string' && bodyVersion !== version)
    return reject(
      400,
      body,
      MCP_ERROR_CODES.headerMismatch,
      'Header mismatch: MCP-Protocol-Version does not match the request',
    )
  if (decodeHeaderValue(input.mcpMethodHeader) !== method)
    return reject(
      400,
      body,
      MCP_ERROR_CODES.headerMismatch,
      'Header mismatch: Mcp-Method does not match the request',
    )
  if (input.mcpNameHeader !== undefined) {
    const name = decodeHeaderValue(input.mcpNameHeader)
    const bodyName = params?.name
    if (
      name === undefined ||
      (typeof bodyName === 'string' && name !== bodyName)
    )
      return reject(
        400,
        body,
        MCP_ERROR_CODES.headerMismatch,
        'Header mismatch: Mcp-Name does not match the request',
      )
  }

  // (3) Method, split by `id` first.
  if (!Object.prototype.hasOwnProperty.call(body, 'id')) {
    if (CLIENT_NOTIFICATIONS.has(method))
      return { kind: 'response', response: { status: 202 } }
    if (SUPPORTED_METHODS.has(method))
      return reject(
        400,
        body,
        MCP_ERROR_CODES.invalidRequest,
        'Invalid Request: this method requires an id',
      )
    return reject(404, body, MCP_ERROR_CODES.methodNotFound, 'Method not found')
  }
  if (!SUPPORTED_METHODS.has(method))
    return reject(404, body, MCP_ERROR_CODES.methodNotFound, 'Method not found')

  // (4) params: the classifier's envelope check, then the method's schema.
  if (sdk.kind === 'reject' && sdk.rung === 'envelope')
    return reject(
      400,
      body,
      MCP_ERROR_CODES.invalidParams,
      'Invalid params: invalid request envelope',
    )
  if (!matchesRequestSchema(method as McpMethod, body))
    return reject(400, body, MCP_ERROR_CODES.invalidParams, 'Invalid params')
  // Steps 2 and 3 already decided the cases of an era-classification
  // rejection. Any other classifier result is not expected here and is
  // rejected, so that an SDK change fails closed.
  if (
    (sdk.kind === 'reject' && sdk.rung !== 'era-classification') ||
    sdk.kind === 'legacy'
  ) {
    const code =
      sdk.kind === 'reject' ? sdk.code : MCP_ERROR_CODES.invalidRequest
    return {
      ...reject(400, body, code, 'Invalid Request'),
      classifier:
        sdk.kind === 'reject'
          ? { rung: sdk.rung, cell: sdk.cell }
          : { rung: 'legacy', cell: 'legacy' },
    }
  }
  return {
    kind: 'request',
    id: body.id as JsonRpcId,
    method: method as McpMethod,
    params: params ?? {},
  }
}
