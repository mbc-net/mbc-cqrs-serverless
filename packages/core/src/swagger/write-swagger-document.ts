/**
 * Formats the OpenAPI document with prettier and writes it to `swagger.json`
 * in the working directory.
 *
 * `bootstrap` calls this without awaiting it, so a write failure does not fail
 * bootstrap. It lives in its own module so that tests can mock it.
 */
export async function writeSwaggerDocument(document: unknown): Promise<void> {
  const fs = await import('fs')
  const prettier = await import('prettier')
  const formatted = await prettier.format(JSON.stringify(document), {
    parser: 'json',
  })
  fs.writeFileSync('swagger.json', formatted)
}
