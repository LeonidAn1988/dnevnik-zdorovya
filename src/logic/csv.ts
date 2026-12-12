export function csvCell(value: unknown): string {
  const original = value === null || value === undefined ? '' : String(value)
  // Spreadsheet readers can interpret text as a formula, even in a quoted cell.
  const suspicious = typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(original)
  const text = suspicious ? `'${original}` : original
  return /[",;\t\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
