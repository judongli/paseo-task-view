export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, "[REDACTED]")
    .replace(/((?:authorization|cookie)\s*:\s*)[^\r\n]+/gi, "$1[REDACTED]")
    .replace(/data:[^;,\s]+;base64,[A-Za-z\d+/_=-]+/gi, "[REDACTED]")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[REDACTED]@")
    .replace(/\bBearer\s+[\w.~+\/=\-]+/gi, "Bearer [REDACTED]")
    .replace(/((?:token|password|passwd|pwd|secret|api[_ -]?key|密码|密钥|令牌)["']?\s*(?:[:=：]|是)\s*)(?:"[^"]*"|'[^']*'|[^\s,，;；&}]+)/gi, "$1[REDACTED]")
    .replace(/\b(?:sk-|apikey_|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[REDACTED]");
}
