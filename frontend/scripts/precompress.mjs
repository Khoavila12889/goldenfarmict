// Nén sẵn asset tĩnh lúc build: Brotli q11 + gzip 9.
// Nginx phục vụ file .br/.gz theo Accept-Encoding, không tốn CPU nén
// mỗi request cho 500 nhân viên và không cần module Brotli ngoài.
import { readdir, readFile, writeFile, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { brotliCompress, gzip, constants } from 'node:zlib'
import { promisify } from 'node:util'

const brotli = promisify(brotliCompress)
const gzipAsync = promisify(gzip)
const root = new URL('../dist', import.meta.url).pathname
const exts = new Set(['.js', '.css', '.svg', '.json', '.wasm', '.webmanifest'])

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await walk(path)
    else if (exts.has(extname(entry.name))) {
      const info = await stat(path)
      // Khong bo qua file nho: nginx gan Content-Encoding theo Accept-Encoding,
      // thieu .br/.gz se phuc vu file goc voi header nen -> ERR_CONTENT_DECODING_FAILED.
      const data = await readFile(path)
      const [br, gz] = await Promise.all([
        brotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
        gzipAsync(data, { level: 9 }),
      ])
      await writeFile(`${path}.br`, br)
      await writeFile(`${path}.gz`, gz)
    }
  }
}

await walk(root)
